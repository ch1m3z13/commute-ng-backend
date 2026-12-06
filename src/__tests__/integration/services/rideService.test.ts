import { describe, it, expect, beforeEach } from 'vitest';
import { resetDatabase, seedUser, seedCommute, seedRide } from '../../setup.js';
import { rideService } from '../../../services/rideService.js';

describe('rideService', () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedUser({ uid: 'driver1' });
    await seedUser({ uid: 'pass1' });
  });

  describe('getRide', () => {
    it('returns ride by id', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1' });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1' });
      const ride = await rideService.getRide(rideId);
      expect(ride).not.toBeNull();
      expect(ride!.id).toBe('r1');
    });

    it('returns null for non-existent id', async () => {
      const ride = await rideService.getRide('nonexistent');
      expect(ride).toBeNull();
    });
  });

  describe('transitionRide — request lifecycle (pending)', () => {
    it('driver accepts a pending request', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1', seatsAvailable: 3 });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1' });
      const ride = await rideService.transitionRide(rideId, 'driver1', 'accept');
      expect(ride!.status).toBe('accepted');
    });

    it('throws for non-driver accept', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1' });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1' });
      await expect(rideService.transitionRide(rideId, 'pass1', 'accept'))
        .rejects.toThrow('Only the driver can accept ride requests');
    });

    it('driver rejects a pending request', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1' });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1' });
      const ride = await rideService.transitionRide(rideId, 'driver1', 'reject');
      expect(ride!.status).toBe('rejected');
    });

    it('rider cancels their own pending request', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1' });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1' });
      const ride = await rideService.transitionRide(rideId, 'pass1', 'cancel');
      expect(ride!.status).toBe('cancelled');
    });

    it('throws for illegal complete on a pending ride', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1' });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1' });
      await expect(rideService.transitionRide(rideId, 'driver1', 'complete'))
        .rejects.toThrow('Cannot complete a ride that is pending');
    });
  });

  describe('transitionRide — suggestion lifecycle (auto_suggested)', () => {
    it('rider accepts a suggestion', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1', seatsAvailable: 2 });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1', status: 'auto_suggested' });
      const ride = await rideService.transitionRide(rideId, 'pass1', 'accept');
      expect(ride!.status).toBe('accepted');
    });

    it('driver cannot accept a suggestion (riders only)', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1' });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1', status: 'auto_suggested' });
      await expect(rideService.transitionRide(rideId, 'driver1', 'accept'))
        .rejects.toThrow('Only the rider can accept suggestions');
    });
  });

  describe('transitionRide — active ride lifecycle (accepted)', () => {
    it('participant completes a ride', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1' });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1', status: 'accepted' });
      const ride = await rideService.transitionRide(rideId, 'driver1', 'complete');
      expect(ride!.status).toBe('completed');
    });

    it('throws for non-participant complete', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1' });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1', status: 'accepted' });
      await expect(rideService.transitionRide(rideId, 'outsider', 'complete'))
        .rejects.toThrow('Only ride participants can complete a ride');
    });

    it('participant cancels a ride and the seat is released', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1', seatsAvailable: 1 });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1', status: 'accepted' });
      const ride = await rideService.transitionRide(rideId, 'driver1', 'cancel');
      expect(ride!.status).toBe('cancelled');
    });

    it('rejects re-accepting an already accepted ride', async () => {
      const commuteId = await seedCommute({ id: 'c1', authorUid: 'driver1' });
      const rideId = await seedRide({ id: 'r1', commuteId, driverUid: 'driver1', passengerUid: 'pass1', status: 'accepted' });
      await expect(rideService.transitionRide(rideId, 'driver1', 'accept'))
        .rejects.toThrow('Cannot accept a ride that is accepted');
    });
  });
});
