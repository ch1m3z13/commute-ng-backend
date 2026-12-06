import { beforeAll, afterAll } from 'vitest';

type GetDb = () => ReturnType<typeof import('../config/database.js').getDb>;

// IMPORTER'S LISTENING: set the test database BEFORE any module that reads
// process.env is executed. We must NOT statically import ../config/database.js
// here — doing so would evaluate its `dotenv/config` + config snapshot while
// this file is still being imported (before the assignments below run), which
// would load the dev SUPABASE_DATABASE_URL out of .env and freeze the test run
// against the LIVE database. Then afterAll would TRUNCATE every table in it.
// Loading database.ts lazily inside beforeAll guarantees the env above is set
// first (dotenv never overrides already-set vars).
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-ci';
process.env.SUPABASE_DATABASE_URL =
  process.env.TEST_DATABASE_URL || 'postgresql://localhost:5432/commute_ng_test';
process.env.DATABASE_URL = process.env.SUPABASE_DATABASE_URL;

const TABLES = ['ride_ratings', 'refresh_tokens', 'chat_messages', 'notifications', 'rides', 'commutes', 'geocache', 'users'];

let getDbRef: GetDb | null = null;

beforeAll(async () => {
  const { initializeDatabase, getDb } = await import('../config/database.js');
  getDbRef = getDb;
  await initializeDatabase();
});

afterAll(async () => {
  for (const table of TABLES) {
    try {
      await getDbRef!().prepare(`TRUNCATE TABLE ${table} CASCADE`).run();
    } catch { /* ignore */ }
  }
});

export async function resetDatabase() {
  for (const table of TABLES) {
    await getDbRef!().prepare(`TRUNCATE TABLE ${table} CASCADE`).run();
  }
}

export async function seedUser(overrides: Partial<{
  uid: string; email: string; displayName: string; passwordHash: string;
  role: string; verificationStatus: string; isVerified: number;
  photoVerified?: number; photoURL?: string;
}> = {}) {
  const uid = overrides.uid || 'test-user-' + Math.random().toString(36).slice(2);
  const now = new Date().toISOString();
  // A 'verified' user is, by default, also photo-verified with a photo on file,
  // matching the real admin-approval flow (which certifies ID + headshot together).
  const verificationStatus = overrides.verificationStatus || 'unverified';
  const photoVerified = overrides.photoVerified ?? (verificationStatus === 'verified' ? 1 : 0);
  await getDbRef!().prepare(`
    INSERT INTO users (uid, displayName, email, role, isVerified, verificationStatus, photoVerified, photoURL, passwordHash, createdAt, updatedAt)
    VALUES (@uid, @displayName, @email, @role, @isVerified, @verificationStatus, @photoVerified, @photoURL, @passwordHash, @now, @now)
  `).run({
    uid,
    displayName: overrides.displayName || 'Test User',
    email: overrides.email || `test-${uid}@example.com`,
    role: overrides.role || 'executive',
    isVerified: overrides.isVerified ?? 0,
    verificationStatus,
    photoVerified,
    photoURL: overrides.photoURL ?? (photoVerified ? 'http://localhost/uploads/seed.jpg' : null),
    passwordHash: overrides.passwordHash || null,
    now,
  });
  return uid;
}

export async function seedCommute(overrides: Partial<{
  id: string; authorUid: string; type: string; status: string;
  shift: string; seatsAvailable: number;
}> = {}) {
  const id = overrides.id || 'test-commute-' + Math.random().toString(36).slice(2);
  const now = new Date().toISOString();
  const authorUid = overrides.authorUid || 'test-user';
  // Matching only surfaces commutes whose author is an approved executive with a
  // headshot. Guarantee an eligible author row so matching tests behave like a
  // real user. Only inserts when the author isn't already explicitly seeded.
  const existingAuthor = await getDbRef!().prepare('SELECT uid FROM users WHERE uid = ?').get(authorUid) as { uid?: string } | undefined;
  if (!existingAuthor) {
    await getDbRef!().prepare(`
      INSERT INTO users (uid, displayName, email, role, isVerified, verificationStatus, photoVerified, photoURL, passwordHash, createdAt, updatedAt)
      VALUES (?, ?, ?, 'executive', 1, 'verified', 1, 'http://localhost/uploads/seed.jpg', NULL, ?, ?)
    `).run(authorUid, 'Seed Driver', `seed-${authorUid}@example.com`, now, now);
  }
  await getDbRef!().prepare(`
    INSERT INTO commutes (id, authorUid, startPoint, startLat, startLng, destination, destLat, destLng, departureTime, seatsAvailable, seatsRemaining, type, status, shift, createdAt, updatedAt)
    VALUES (@id, @authorUid, 'Test Start', 9.0579, 7.4951, 'Test End', 9.0650, 7.4914, '08:00 AM', @seats, @seats, @type, @status, @shift, @now, @now)
  `).run({
    id,
    authorUid,
    seats: overrides.seatsAvailable ?? 3,
    type: overrides.type || 'offer',
    status: overrides.status || 'active',
    shift: overrides.shift || 'morning',
    now,
  });
  return id;
}

export async function seedRide(overrides: Partial<{
  id: string; commuteId: string; driverUid: string; passengerUid: string; status: string;
}> = {}) {
  const id = overrides.id || 'test-ride-' + Math.random().toString(36).slice(2);
  const now = new Date().toISOString();
  await getDbRef!().prepare(`
    INSERT INTO rides (id, commuteId, driverUid, passengerUid, passengerName, startPoint, destination, departureTime, seatsAvailable, status, createdAt, updatedAt)
    VALUES (@id, @commuteId, @driverUid, @passengerUid, 'Test Passenger', 'Start', 'End', '08:00 AM', 1, @status, @now, @now)
  `).run({
    id,
    commuteId: overrides.commuteId || 'test-commute',
    driverUid: overrides.driverUid || 'driver-uid',
    passengerUid: overrides.passengerUid || 'passenger-uid',
    status: overrides.status || 'pending',
    now,
  });
  return id;
}

export async function seedNotification(overrides: Partial<{
  id: string; recipientUid: string; type: string; actorUid: string;
}> = {}) {
  const id = overrides.id || 'test-notif-' + Math.random().toString(36).slice(2);
  const now = new Date().toISOString();
  await getDbRef!().prepare(`
    INSERT INTO notifications (id, recipientUid, type, rideId, actorUid, actorName, startPoint, destination, departureTime, read, createdAt)
    VALUES (@id, @recipientUid, @type, 'test-ride', @actorUid, 'Test Actor', 'Start', 'End', '08:00 AM', 0, @now)
  `).run({
    id,
    recipientUid: overrides.recipientUid || 'test-user',
    type: overrides.type || 'ride_request',
    actorUid: overrides.actorUid || 'actor-uid',
    now,
  });
  return id;
}
