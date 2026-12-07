import { describe, it, expect, beforeEach } from 'vitest';
import { resetDatabase, seedUser, seedRide } from '../../setup.js';
import { ratingService } from '../../../services/ratingService.js';
import { userService } from '../../../services/userService.js';

// Regression cover for the ratings path, which previously failed on every call:
// ratingService wrote and queried `ratee_uid`, a column ride_ratings never had.
describe('ratingService', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('records a rating against the counterparty and recalculates their average', async () => {
    await seedUser({ uid: 'driver-1' });
    await seedUser({ uid: 'rider-1' });
    const rideId = await seedRide({
      driverUid: 'driver-1',
      passengerUid: 'rider-1',
      status: 'completed',
    });

    const rating = await ratingService.rateRide(rideId, 'rider-1', 4, 'Smooth');

    expect(rating.rateeUid).toBe('driver-1');
    expect(rating.raterUid).toBe('rider-1');

    const driver = await userService.getUser('driver-1');
    expect(driver?.rating).toBeCloseTo(4, 5);

    const summary = await ratingService.getUserRatings('driver-1');
    expect(summary.count).toBe(1);
    expect(summary.average).toBeCloseTo(4, 5);
  });

  it('rejects a second rating from the same rater on the same ride', async () => {
    await seedUser({ uid: 'driver-2' });
    await seedUser({ uid: 'rider-2' });
    const rideId = await seedRide({
      driverUid: 'driver-2',
      passengerUid: 'rider-2',
      status: 'completed',
    });

    await ratingService.rateRide(rideId, 'rider-2', 5);
    await expect(ratingService.rateRide(rideId, 'rider-2', 3)).rejects.toThrow(/Already rated/);
  });

  it('rejects rating a ride that is not completed', async () => {
    await seedUser({ uid: 'driver-3' });
    await seedUser({ uid: 'rider-3' });
    const rideId = await seedRide({
      driverUid: 'driver-3',
      passengerUid: 'rider-3',
      status: 'accepted',
    });

    await expect(ratingService.rateRide(rideId, 'rider-3', 5)).rejects.toThrow(/completed/);
  });
});
