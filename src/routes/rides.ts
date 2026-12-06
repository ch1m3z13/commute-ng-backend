import { Router, Response } from 'express';
import { AuthenticatedRequest, authenticateToken } from '../middleware/auth.js';
import { rideService } from '../services/rideService.js';
import { notificationService } from '../services/notificationService.js';
import { userService } from './../services/userService.js';
import { commuteService } from './../services/commuteService.js';
import { geocodingService } from './../services/geocodingService.js';
import { ratingService } from './../services/ratingService.js';
import { z } from 'zod';

const router = Router();

router.get('/my-bookings', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rides = await rideService.getRidesForPassenger(req.user!.uid);
    return res.json({ rides });
  } catch (error) {
    console.error('Error fetching bookings:', error);
    return res.status(500).json({ error: 'Failed to fetch bookings' });
  }
});

router.get('/my-requests', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rides = await rideService.getRidesForDriver(req.user!.uid);
    return res.json({ rides });
  } catch (error) {
    console.error('Error fetching requests:', error);
    return res.status(500).json({ error: 'Failed to fetch requests' });
  }
});

router.get('/my-suggestions', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rides = await rideService.getAutoSuggestedRides(req.user!.uid);
    return res.json({ rides });
  } catch (error) {
    console.error('Error fetching suggestions:', error);
    return res.status(500).json({ error: 'Failed to fetch suggestions' });
  }
});

router.get('/activity', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const activity = await rideService.getActivityHistory(req.user!.uid);
    return res.json({ activity });
  } catch (error) {
    console.error('Error fetching activity history:', error);
    return res.status(500).json({ error: 'Failed to fetch activity history' });
  }
});

function transitionError(error: unknown, res: Response, fallback: string) {
  const msg = (error as { message?: string })?.message || '';
  // Policy & capacity failures are client errors, not 500s.
  if (msg === 'No seats available' || msg.startsWith('Cannot ')) {
    return res.status(400).json({ error: msg });
  }
  if (msg.startsWith('Only ')) {
    return res.status(403).json({ error: msg });
  }
  console.error(error);
  return res.status(500).json({ error: fallback });
}

router.patch('/:id/accept-suggestion', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    // Accepting a suggestion binds the acceptor to a ride partner — both sides
    // must be vet-able.
    const actor = await userService.getUser(req.user!.uid);
    if (actor && !userService.isEligibleForMatching(actor)) {
      return res.status(403).json({ error: 'Verify your identity and profile photo before accepting a ride suggestion.' });
    }
    const updatedRide = await rideService.transitionRide(req.params.id, req.user!.uid, 'accept');
    if (!updatedRide) return res.status(404).json({ error: 'Ride not found' });
    return res.json(updatedRide);
  } catch (error) {
    return transitionError(error, res, 'Failed to accept suggestion');
  }
});

router.patch('/:id/decline-suggestion', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const updatedRide = await rideService.transitionRide(req.params.id, req.user!.uid, 'reject');
    if (!updatedRide) return res.status(404).json({ error: 'Ride not found' });
    return res.json(updatedRide);
  } catch (error) {
    return transitionError(error, res, 'Failed to decline suggestion');
  }
});

router.get('/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const ride = await rideService.getRide(req.params.id);
    if (!ride) {
      return res.status(404).json({ error: 'Ride not found' });
    }

    const hasAccess = ride.driverUid === req.user!.uid || ride.passengerUid === req.user!.uid;
    if (!hasAccess) {
      return res.status(403).json({ error: 'Access denied' });
    }

    return res.json(ride);
  } catch (error) {
    console.error('Error fetching ride:', error);
    return res.status(500).json({ error: 'Failed to fetch ride' });
  }
});

router.post('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { commuteId } = req.body;

    if (!commuteId) {
      return res.status(400).json({ error: 'commuteId is required' });
    }

    const commute = await commuteService.getCommute(commuteId);
    if (!commute) {
      return res.status(404).json({ error: 'Commute not found' });
    }

    if (commute.authorUid === req.user!.uid) {
      return res.status(400).json({ error: 'Cannot request your own commute' });
    }

    if (commute.status !== 'active') {
      return res.status(400).json({ error: 'Commute is not available' });
    }

    // Check capacity
    const seatsRemaining = commute.seatsRemaining ?? commute.seatsAvailable;
    if (seatsRemaining <= 0) {
      return res.status(400).json({ error: 'No seats available on this commute' });
    }

    const user = await userService.getUser(req.user!.uid);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // The requesting passenger must be vet-able so the driver sees their face.
    if (!userService.isEligibleForMatching(user)) {
      return res.status(403).json({ error: 'Verify your identity and profile photo before requesting to join a ride.' });
    }

    const ride = await rideService.requestRide(
      req.user!.uid,
      user.displayName,
      user.photoURL || null,
      commuteId,
      {
        driverUid: commute.authorUid,
        startPoint: commute.startPoint,
        destination: commute.destination,
        departureTime: commute.departureTime,
        seatsAvailable: commute.seatsAvailable,
        carMake: commute.carMake,
        carModel: commute.carModel,
        carYear: commute.carYear,
        plateNumber: commute.plateNumber,
      },
      req.body.matchScore,
      req.body.detourMeters,
    );

    await notificationService.createNotification(commute.authorUid, {
      type: 'ride_request',
      rideId: ride.id!,
      commuteId,
      actorUid: req.user!.uid,
      actorName: user.displayName,
      actorPhoto: user.photoURL ?? undefined,
      startPoint: commute.startPoint,
      destination: commute.destination,
      departureTime: commute.departureTime,
    });

    return res.status(201).json(ride);
  } catch (error) {
    console.error('Error creating ride:', error);
    return res.status(500).json({ error: 'Failed to create ride' });
  }
});

router.patch('/:id/accept', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    // The driver accepting a request must be vet-able too.
    const actor = await userService.getUser(req.user!.uid);
    if (actor && !userService.isEligibleForMatching(actor)) {
      return res.status(403).json({ error: 'Verify your identity and profile photo before accepting a ride request.' });
    }
    const updatedRide = await rideService.transitionRide(req.params.id, req.user!.uid, 'accept');
    if (!updatedRide) return res.status(404).json({ error: 'Ride not found' });
    return res.json(updatedRide);
  } catch (error) {
    return transitionError(error, res, 'Failed to accept ride');
  }
});

router.patch('/:id/reject', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const updatedRide = await rideService.transitionRide(req.params.id, req.user!.uid, 'reject');
    if (!updatedRide) return res.status(404).json({ error: 'Ride not found' });
    return res.json(updatedRide);
  } catch (error) {
    return transitionError(error, res, 'Failed to reject ride');
  }
});

router.patch('/:id/complete', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const updatedRide = await rideService.transitionRide(req.params.id, req.user!.uid, 'complete');
    if (!updatedRide) return res.status(404).json({ error: 'Ride not found' });
    return res.json(updatedRide);
  } catch (error) {
    return transitionError(error, res, 'Failed to complete ride');
  }
});

router.patch('/:id/cancel', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const updatedRide = await rideService.transitionRide(req.params.id, req.user!.uid, 'cancel');
    if (!updatedRide) return res.status(404).json({ error: 'Ride not found' });
    return res.json(updatedRide);
  } catch (error) {
    return transitionError(error, res, 'Failed to cancel ride');
  }
});

const rateRideSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(500).optional(),
});

router.post('/:id/rate', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const parsed = rateRideSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.errors });
    }

    const { rating, comment } = parsed.data;
    const result = await ratingService.rateRide(req.params.id, req.user!.uid, rating, comment);
    return res.status(201).json(result);
  } catch (error: any) {
    console.error('Error rating ride:', error);
    if (error.message?.includes('Already rated')) {
      return res.status(409).json({ error: error.message });
    }
    if (error.message?.includes('not found') || error.message?.includes('Only ride participants')) {
      return res.status(400).json({ error: error.message });
    }
    return res.status(500).json({ error: 'Failed to rate ride' });
  }
});

router.get('/:id/rating', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rating = await ratingService.getRideRating(req.params.id);
    return res.json({ rating });
  } catch (error) {
    console.error('Error fetching rating:', error);
    return res.status(500).json({ error: 'Failed to fetch rating' });
  }
});

export default router;
