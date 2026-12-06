import { getDb } from '../config/database.js';
import { Ride, Notification as RideNotification, ActivityItem } from '../models/types.js';
import { userService as userSvcModule } from './userService.js';
import { commuteService as commuteSvcModule } from './commuteService.js';
import { notificationService as notifSvcModule } from './notificationService.js';
import { randomUUID } from 'node:crypto';

// --- Deep-module seam: the ride-booking lifecycle ---------------------------
//
// Everything a ride can be, and every legal way it can change, lives behind the
// single `transitionRide` entry point. Role checks, capacity accounting, and
// per-transition notifications are internal to the module — route handlers only
// translate this interface into HTTP.

export type RideStatus =
  | 'auto_suggested' // created by the matcher for a driver↔rider pairing
  | 'pending' // a rider requested a seat on a driver's commute
  | 'accepted'
  | 'rejected'
  | 'completed'
  | 'cancelled';

export type RideAction = 'accept' | 'reject' | 'complete' | 'cancel';

type Role = 'driver' | 'rider' | 'admin' | 'none';

// Dependencies are injected so the state machine can be unit-tested past its own
// interface ("accept dependencies, don't create them") with a DB stand-in and
// fake services — without a port adapter layer, since each dep is owned/in-process.
type UserSvc = Pick<typeof userSvcModule, 'getUser' | 'checkIsAdmin'>;
type CommuteSvc = Pick<typeof commuteSvcModule, 'getCommute' | 'decrementSeats' | 'incrementSeats'>;
type NotifSvc = Pick<typeof notifSvcModule, 'createNotification'>;

export interface RideServiceDeps {
  userService: UserSvc;
  commuteService: CommuteSvc;
  notificationService: NotifSvc;
}

/** Inputs for a matcher-generated suggestion ride. */
export interface SuggestionInput {
  commuteId: string;
  driverUid: string;
  passengerUid: string;
  passengerName?: string;
  startPoint: string;
  destination: string;
  departureTime: string;
  seatsAvailable: number;
  vehicle?: {
    carMake?: string;
    carModel?: string;
    carYear?: string;
    plateNumber?: string;
  };
  matchScore?: number;
  detourMeters?: number;
}

function toRide(row: Record<string, unknown>): Ride {
  return {
    ...row,
    matchScore: row.matchScore != null ? Number(row.matchScore) : undefined,
    detourMeters: row.detourMeters != null ? Number(row.detourMeters) : undefined,
    passengerPhotoURL: row.passengerPhoto ?? row.passengerPhotoURL ?? null,
  } as unknown as Ride;
}

const ACTOR_FALLBACK: Record<string, string> = {
  request_accepted: 'Your driver',
  request_rejected: 'The driver',
  auto_accepted: 'Your rider',
  ride_completed: 'A ride participant',
  ride_cancelled: 'A ride participant',
};

export class RideService {
  private userOverride?: UserSvc;
  private commuteOverride?: CommuteSvc;
  private notifOverride?: NotifSvc;

  constructor(deps: Partial<RideServiceDeps> = {}) {
    this.userOverride = deps.userService;
    this.commuteOverride = deps.commuteService;
    this.notifOverride = deps.notificationService;
  }

  // Module singletons (userService / commuteService / notificationService) are
  // resolved lazily at call time, not construction time. commuteService↔rideService
  // share a static ESM import cycle; depending on module-evaluation order the
  // singleton can still be unassigned when this class is first constructed, so we
  // never read it from the constructor.
  private get users(): UserSvc {
    return this.userOverride ?? userSvcModule;
  }
  private get commutes(): CommuteSvc {
    return this.commuteOverride ?? commuteSvcModule;
  }
  private get notifs(): NotifSvc {
    return this.notifOverride ?? notifSvcModule;
  }

  // --- Reads ---------------------------------------------------------------

  async getRide(rideId: string): Promise<Ride | null> {
    const row = await getDb().prepare('SELECT * FROM rides WHERE id = ?').get(rideId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return toRide(row);
  }

  async getRidesForPassenger(passengerUid: string): Promise<Ride[]> {
    const rows = await getDb().prepare(`
      SELECT r.*, u.displayName as driverName, u.photoURL as driverPhotoURL
      FROM rides r
      LEFT JOIN users u ON r.driverUid = u.uid
      WHERE r.passengerUid = ? ORDER BY r.createdAt DESC
    `).all(passengerUid) as Record<string, unknown>[];
    return rows.map(toRide);
  }

  async getRidesForDriver(driverUid: string): Promise<Ride[]> {
    const rows = await getDb().prepare(`
      SELECT r.*, u.displayName as passengerName, u.photoURL as passengerPhotoURL
      FROM rides r
      LEFT JOIN users u ON r.passengerUid = u.uid
      WHERE r.driverUid = ? ORDER BY r.createdAt DESC
    `).all(driverUid) as Record<string, unknown>[];
    return rows.map(toRide);
  }

  async getRidesForCommute(commuteId: string): Promise<Ride[]> {
    const rows = await getDb().prepare('SELECT * FROM rides WHERE commuteId = ? ORDER BY createdAt DESC').all(commuteId) as Record<string, unknown>[];
    return rows.map(toRide);
  }

  async getAutoSuggestedRides(passengerUid: string): Promise<Ride[]> {
    const rows = await getDb().prepare(`
      SELECT r.*, u.displayName as driverName, u.photoURL as driverPhotoURL
      FROM rides r
      LEFT JOIN users u ON r.driverUid = u.uid
      WHERE r.passengerUid = ? AND r.status = 'auto_suggested'
      ORDER BY r.matchScore DESC, r.createdAt DESC
    `).all(passengerUid) as Record<string, unknown>[];
    return rows.map(toRide);
  }

  /** Combined history of commutes the user published and rides they participated
   *  in (as passenger or driver), newest first. Powers the Activity History view. */
  async getActivityHistory(uid: string, limit = 50): Promise<ActivityItem[]> {
    const rideRows = await getDb().prepare(`
      SELECT r.*,
        dr.displayName AS driverName, dr.photoURL AS driverPhotoURL,
        pa.displayName AS passengerName, pa.photoURL AS passengerPhotoURL
      FROM rides r
      LEFT JOIN users dr ON r.driverUid = dr.uid
      LEFT JOIN users pa ON r.passengerUid = pa.uid
      WHERE r.driverUid = ? OR r.passengerUid = ?
      ORDER BY r.createdAt DESC
    `).all(uid, uid) as Record<string, unknown>[];

    const commuteRows = await getDb().prepare(`
      SELECT c.*, u.displayName AS authorName, u.photoURL AS authorPhoto
      FROM commutes c
      LEFT JOIN users u ON c.authorUid = u.uid
      WHERE c.authorUid = ?
      ORDER BY c.createdAt DESC
    `).all(uid) as Record<string, unknown>[];

    const items: ActivityItem[] = [
      ...commuteRows.map((c) => ({
        id: c.id as string,
        kind: 'commute' as const,
        role: 'owner' as const,
        startPoint: c.startPoint as string,
        destination: c.destination as string,
        departureTime: c.departureTime as string,
        status: (c.status as string) || 'active',
        carMake: c.carMake as string | undefined,
        carModel: c.carModel as string | undefined,
        carYear: c.carYear as string | undefined,
        plateNumber: c.plateNumber as string | undefined,
        createdAt: c.createdAt as string,
        updatedAt: c.updatedAt as string | undefined,
      })),
      ...rideRows.map((r) => ({
        id: r.id as string,
        kind: 'ride' as const,
        role: (r.driverUid === uid ? 'driver' : 'passenger') as ActivityItem['role'],
        startPoint: r.startPoint as string,
        destination: r.destination as string,
        departureTime: r.departureTime as string,
        status: r.status as string,
        carMake: r.carMake as string | undefined,
        carModel: r.carModel as string | undefined,
        carYear: r.carYear as string | undefined,
        plateNumber: r.plateNumber as string | undefined,
        matchScore: r.matchScore != null ? Number(r.matchScore) : undefined,
        detourMeters: r.detourMeters != null ? Number(r.detourMeters) : undefined,
        counterpartyName: (r.driverUid === uid ? r.passengerName : r.driverName) as string | undefined,
        counterpartyPhoto: (r.driverUid === uid ? r.passengerPhotoURL : r.driverPhotoURL) as string | undefined,
        createdAt: r.createdAt as string,
        updatedAt: r.updatedAt as string | undefined,
      })),
    ];

    items.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return items.slice(0, limit);
  }

  // --- Creation -------------------------------------------------------------

  async createRide(data: Omit<Ride, 'id' | 'createdAt'>): Promise<Ride> {
    const id = randomUUID();
    const now = new Date().toISOString();
    const rideData = {
      id,
      commuteId: data.commuteId,
      driverUid: data.driverUid,
      passengerUid: data.passengerUid,
      passengerName: data.passengerName || null,
      passengerPhoto: data.passengerPhoto || null,
      startPoint: data.startPoint,
      destination: data.destination,
      departureTime: data.departureTime,
      seatsAvailable: data.seatsAvailable,
      carMake: data.carMake || null,
      carModel: data.carModel || null,
      carYear: data.carYear || null,
      plateNumber: data.plateNumber || null,
      status: data.status || 'pending',
      matchScore: data.matchScore ?? null,
      detourMeters: data.detourMeters ?? null,
      createdAt: now,
      updatedAt: now,
    };

    await getDb().prepare(`
      INSERT INTO rides (id, commuteId, driverUid, passengerUid, passengerName, passengerPhoto, startPoint, destination, departureTime, seatsAvailable, carMake, carModel, carYear, plateNumber, status, matchScore, detourMeters, createdAt, updatedAt)
      VALUES (@id, @commuteId, @driverUid, @passengerUid, @passengerName, @passengerPhoto, @startPoint, @destination, @departureTime, @seatsAvailable, @carMake, @carModel, @carYear, @plateNumber, @status, @matchScore, @detourMeters, @createdAt, @updatedAt)
    `).run(rideData);

    return { ...rideData } as unknown as Ride;
  }

  async requestRide(
    passengerUid: string,
    passengerName: string,
    passengerPhoto: string | null,
    commuteId: string,
    commuteData: {
      driverUid: string;
      startPoint: string;
      destination: string;
      departureTime: string;
      seatsAvailable: number;
      carMake?: string;
      carModel?: string;
      carYear?: string;
      plateNumber?: string;
    },
    matchScore?: number,
    detourMeters?: number,
  ): Promise<Ride> {
    return this.createRide({
      commuteId,
      driverUid: commuteData.driverUid,
      passengerUid,
      passengerName,
      passengerPhoto: passengerPhoto ?? undefined,
      startPoint: commuteData.startPoint,
      destination: commuteData.destination,
      departureTime: commuteData.departureTime,
      seatsAvailable: commuteData.seatsAvailable,
      carMake: commuteData.carMake,
      carModel: commuteData.carModel,
      carYear: commuteData.carYear,
      plateNumber: commuteData.plateNumber,
      status: 'pending',
      matchScore,
      detourMeters,
    });
  }

  /** A matcher-generated ride pair (driver ↔ rider) waiting for the rider to
   *  accept. Both the offer and find auto-match paths funnel through here so
   *  suggestion creation shares the same insert/status semantics. */
  async createSuggestion(input: SuggestionInput): Promise<Ride> {
    return this.createRide({
      commuteId: input.commuteId,
      driverUid: input.driverUid,
      passengerUid: input.passengerUid,
      passengerName: input.passengerName,
      startPoint: input.startPoint,
      destination: input.destination,
      departureTime: input.departureTime,
      seatsAvailable: input.seatsAvailable,
      carMake: input.vehicle?.carMake,
      carModel: input.vehicle?.carModel,
      carYear: input.vehicle?.carYear,
      plateNumber: input.vehicle?.plateNumber,
      matchScore: input.matchScore,
      detourMeters: input.detourMeters,
      status: 'auto_suggested',
    });
  }

  // --- Transition (the deep seam) -------------------------------------------

  /**
   * Move a ride through its lifecycle. A single entry point for every allowed
   * action, enforcing:
   *   • the acting role (driver / rider / admin) for the current status,
   *   • that the transition is legal for the current status,
   *   • seat accounting on the owning commute (decrement on booking, increment
   *     when a booked ride is cancelled),
   *   • the counterparty notification.
   * Returns null when the ride does not exist; throws a descriptive Error for
   * any illegal or unauthorized transition.
   *
   * Transition table (status → action → allowed actor → next status):
   *   pending        + accept → driver  → accepted     (decrement, notify rider)
   *   pending        + reject → driver  → rejected     (notify rider)
   *   pending        + cancel → rider/admin → cancelled
   *   auto_suggested + accept → rider   → accepted     (decrement, notify driver)
   *   auto_suggested + reject → rider   → rejected     (notify driver)
   *   auto_suggested + cancel → admin   → cancelled
   *   accepted       + complete → participant → completed (notify counterparty)
   *   accepted       + cancel   → participant/admin → cancelled (increment, notify if participant)
   */
  async transitionRide(rideId: string, actorUid: string, action: RideAction): Promise<Ride | null> {
    const ride = await this.getRide(rideId);
    if (!ride) return null;

    const role = await this.roleFor(ride, actorUid);
    const status = ride.status as RideStatus;

    let nextStatus: RideStatus;
    let seatEffect: 'decrement' | 'increment' | null = null;
    let notify: { type: string; recipient: string; fallback: string } | null = null;

    switch (`${status}:${action}`) {
      case 'pending:accept':
        requireRole(role, 'driver', 'Only the driver can accept ride requests');
        nextStatus = 'accepted';
        seatEffect = 'decrement';
        notify = { type: 'request_accepted', recipient: ride.passengerUid, fallback: ACTOR_FALLBACK.request_accepted };
        break;
      case 'pending:reject':
        requireRole(role, 'driver', 'Only the driver can reject ride requests');
        nextStatus = 'rejected';
        notify = { type: 'request_rejected', recipient: ride.passengerUid, fallback: ACTOR_FALLBACK.request_rejected };
        break;
      case 'pending:cancel':
        requireRole(role, ['rider', 'admin'], 'Only the requesting rider or an admin can cancel a pending ride');
        nextStatus = 'cancelled';
        break;
      case 'auto_suggested:accept':
        requireRole(role, 'rider', 'Only the rider can accept suggestions');
        nextStatus = 'accepted';
        seatEffect = 'decrement';
        notify = { type: 'auto_accepted', recipient: ride.driverUid, fallback: ACTOR_FALLBACK.auto_accepted };
        break;
      case 'auto_suggested:reject':
        requireRole(role, 'rider', 'Only the rider can decline suggestions');
        nextStatus = 'rejected';
        notify = { type: 'request_rejected', recipient: ride.driverUid, fallback: ACTOR_FALLBACK.request_rejected };
        break;
      case 'auto_suggested:cancel':
        requireRole(role, 'admin', 'Only an admin can cancel a suggestion');
        nextStatus = 'cancelled';
        break;
      case 'accepted:complete':
        requireRole(role, ['driver', 'rider'], 'Only ride participants can complete a ride');
        nextStatus = 'completed';
        notify = {
          type: 'ride_completed',
          recipient: role === 'driver' ? ride.passengerUid : ride.driverUid,
          fallback: ACTOR_FALLBACK.ride_completed,
        };
        break;
      case 'accepted:cancel':
        requireRole(role, ['driver', 'rider', 'admin'], 'Only ride participants or admins can cancel a ride');
        nextStatus = 'cancelled';
        seatEffect = 'increment';
        // Admin cancellations don't need a counterparty notification.
        if (role !== 'admin') {
          notify = {
            type: 'ride_cancelled',
            recipient: role === 'driver' ? ride.passengerUid : ride.driverUid,
            fallback: ACTOR_FALLBACK.ride_cancelled,
          };
        }
        break;
      default:
        throw new Error(`Cannot ${action} a ride that is ${status}`);
    }

    // Capacity first: for accepts this gates the transition on a free seat and the
    // seat is accounted before the status write.
    if (seatEffect === 'decrement') {
      await this.commutes.decrementSeats(ride.commuteId)
        .then((ok) => { if (!ok) throw new Error('No seats available'); });
    } else if (seatEffect === 'increment') {
      await this.commutes.incrementSeats(ride.commuteId);
    }

    await getDb().prepare('UPDATE rides SET status = ?, updatedAt = ? WHERE id = ?')
      .run(nextStatus, new Date().toISOString(), rideId);

    if (notify) {
      await this.notifyTransition(notify.type, notify.recipient, notify.fallback, rideId, actorUid);
    }

    return this.getRide(rideId);
  }

  async deleteRide(rideId: string, uid: string): Promise<boolean> {
    const ride = await this.getRide(rideId);
    if (!ride) return false;

    const isAdmin = await this.users.checkIsAdmin(uid);
    if (ride.driverUid !== uid && !isAdmin) {
      throw new Error('Unauthorized to delete this ride');
    }

    await getDb().prepare('DELETE FROM rides WHERE id = ?').run(rideId);
    return true;
  }

  // --- Internals ------------------------------------------------------------

  private async roleFor(ride: Ride, actorUid: string): Promise<Role> {
    if (actorUid === ride.driverUid) return 'driver';
    if (actorUid === ride.passengerUid) return 'rider';
    if (await this.users.checkIsAdmin(actorUid)) return 'admin';
    return 'none';
  }

  private async notifyTransition(
    type: string,
    recipient: string,
    fallback: string,
    rideId: string,
    actorUid: string,
  ): Promise<void> {
    const ride = await this.getRide(rideId);
    if (!ride) return;
    const actor = await this.users.getUser(actorUid);
    await this.notifs.createNotification(recipient, {
      type: type as RideNotification['type'],
      rideId: ride.id!,
      actorUid,
      actorName: actor?.displayName || fallback,
      actorPhoto: actor?.photoURL ?? undefined,
      startPoint: ride.startPoint,
      destination: ride.destination,
      departureTime: ride.departureTime,
    }).catch((err: Error) => console.error(`[Notification] Failed to notify ${type}:`, err?.message));
  }
}

function requireRole(role: Role, allowed: Role | Role[], message: string): void {
  const ok = Array.isArray(allowed) ? allowed.includes(role) : role === allowed;
  if (!ok) throw new Error(message);
}

export const rideService = new RideService();
