import { Router, Response } from 'express';
import { AuthenticatedRequest, authenticateToken } from '../middleware/auth.js';
import { commuteService } from '../services/commuteService.js';
import { userService } from '../services/userService.js';
import { geocodingService } from '../services/geocodingService.js';
import { z } from 'zod';

const router = Router();

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function isIsoDate(value: string): boolean {
  return ISO_DATE_RE.test(value) && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime());
}

// Autocomplete endpoint — get location suggestions
router.get('/autocomplete', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { q } = req.query;
    if (!q || typeof q !== 'string') {
      return res.status(400).json({ error: 'q parameter is required' });
    }
    const results = await geocodingService.autocomplete(q);
    return res.json({ results });
  } catch (error: any) {
    console.error('Autocomplete error:', error);
    return res.status(400).json({ error: error.message || 'Autocomplete failed' });
  }
});

// Area suggestions (by name) — for the manual-fallback picker so users can
// choose a known Abuja area without knowing coordinates.
router.get('/geocode/areas', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const rawLimit = Number(req.query.limit) || 8;
    const limit = Math.max(1, Math.min(20, rawLimit));
    if (!q) {
      return res.status(400).json({ error: 'q parameter is required' });
    }
    const results = await geocodingService.suggestAreas(q, limit);
    return res.json({ results });
  } catch (error: any) {
    console.error('Area suggestions error:', error);
    return res.status(400).json({ error: error.message || 'Failed to get area suggestions' });
  }
});

// Geocoding endpoint — convert address to lat/lng
router.get('/geocode', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { q } = req.query;
    if (!q || typeof q !== 'string') {
      return res.status(400).json({ error: 'q parameter is required' });
    }
    const result = await geocodingService.geocode(q);
    return res.json({ results: [{ lat: result.lat, lng: result.lng, displayName: result.displayName }] });
  } catch (error: any) {
    console.error('Geocoding error:', error);
    return res.status(400).json({ error: error.message || 'Geocoding failed' });
  }
});

const createCommuteSchema = z.object({
  startPoint: z.string().min(1).max(200),
  destination: z.string().min(1).max(200),
  departureTime: z.string().min(1),
  seatsAvailable: z.number().int().min(1).max(6),
  carMake: z.string().min(1).max(50).optional(),
  carModel: z.string().min(1).max(50).optional(),
  carYear: z.string().regex(/^\d{4}$/).optional(),
  plateNumber: z.string().min(1).max(20).optional(),
  shift: z.enum(['morning', 'evening']).optional(),
  recurring: z.boolean().optional(),
  daysOfWeek: z.array(z.string()).optional(),
  // ISO date a one-off commute runs on; ignored for recurring commutes.
  commuteDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  type: z.enum(['offer', 'request']).default('offer'),
  // Optional: if client already has coordinates (e.g. from autocomplete).
  // nullish() lets the client send literal null (field untouched) without
  // failing validation — null coords fall back to geocoding in the service.
  startLat: z.number().nullish(),
  startLng: z.number().nullish(),
  destLat: z.number().nullish(),
  destLng: z.number().nullish(),
  pickupRadiusMeters: z.number().int().min(500).max(5000).optional(),
  timeFlexibilityMinutes: z.number().int().min(5).max(120).optional(),
});

const updateCommuteSchema = z.object({
  startPoint: z.string().min(1).max(200).optional(),
  destination: z.string().min(1).max(200).optional(),
  departureTime: z.string().min(1).optional(),
  seatsAvailable: z.number().int().min(1).max(6).optional(),
  carMake: z.string().min(1).max(50).optional(),
  carModel: z.string().min(1).max(50).optional(),
  carYear: z.string().regex(/^\d{4}$/).optional(),
  plateNumber: z.string().min(1).max(20).optional(),
  shift: z.enum(['morning', 'evening']).optional(),
  recurring: z.boolean().optional(),
  daysOfWeek: z.array(z.string()).optional(),
  commuteDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  startLat: z.number().nullish(),
  startLng: z.number().nullish(),
  destLat: z.number().nullish(),
  destLng: z.number().nullish(),
  pickupRadiusMeters: z.number().int().min(500).max(5000).optional(),
  timeFlexibilityMinutes: z.number().int().min(5).max(120).optional(),
  status: z.enum(['active', 'completed', 'cancelled']).optional(),
});

router.get('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { type, status, authorUid } = req.query;

    const commutes = await commuteService.getCommutes({
      type: type as 'offer' | 'request' | undefined,
      status: status as 'active' | 'completed' | 'cancelled' | undefined,
      authorUid: authorUid as string | undefined,
    });

    return res.json(commutes);
  } catch (error) {
    console.error('Error fetching commutes:', error);
    return res.status(500).json({ error: 'Failed to fetch commutes' });
  }
});

/**
 * Geospatial matching endpoint.
 * GET /api/commutes/match?pickupLat=...&pickupLng=...&dropoffLat=...&dropoffLng=...&desiredTime=...&shift=...
 */
router.get('/match', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { pickupLat, pickupLng, dropoffLat, dropoffLng, desiredTime, shift, date } = req.query;

    if (!pickupLat || !pickupLng || !dropoffLat || !dropoffLng || !desiredTime || !shift) {
      return res.status(400).json({
        error: 'pickupLat, pickupLng, dropoffLat, dropoffLng, desiredTime, and shift are required',
      });
    }

    if (date && !isIsoDate(date as string)) {
      return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    }

    // Both sides of a ride must be vet-able: the passenger searching must have
    // a verified identity and an approved headshot, otherwise a driver would be
    // agreeing to carry a stranger whose face they have never seen.
    const searcher = await userService.getUser(req.user!.uid);
    if (!searcher || !userService.isEligibleForMatching(searcher)) {
      return res.status(403).json({ error: 'Verify your email, identity, and profile photo before searching for rides.' });
    }

    const pLat = parseFloat(pickupLat as string);
    const pLng = parseFloat(pickupLng as string);
    const dLat = parseFloat(dropoffLat as string);
    const dLng = parseFloat(dropoffLng as string);

    if (isNaN(pLat) || isNaN(pLng) || isNaN(dLat) || isNaN(dLng)) {
      return res.status(400).json({ error: 'Invalid coordinates' });
    }

    if (shift !== 'morning' && shift !== 'evening') {
      return res.status(400).json({ error: 'shift must be morning or evening' });
    }

    const matches = await commuteService.searchCommutes({
      pickupLat: pLat,
      pickupLng: pLng,
      dropoffLat: dLat,
      dropoffLng: dLng,
      desiredTime: desiredTime as string,
      shift: shift as 'morning' | 'evening',
      date: date as string | undefined,
    });

    return res.json({ matches });
  } catch (error) {
    console.error('Error matching commutes:', error);
    return res.status(500).json({ error: 'Failed to search commutes' });
  }
});

/**
 * Legacy search endpoint (kept for backward compat, now uses geocoding).
 */
router.get('/search', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { from, to, desiredTime, shift, date } = req.query;

    if (!from || !to) {
      return res.status(400).json({ error: 'from and to query parameters are required' });
    }

    if (date && !isIsoDate(date as string)) {
      return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    }

    // Geocode the from/to addresses
    let pLat: number, pLng: number, dLat: number, dLng: number;
    try {
      const fromGeo = await geocodingService.geocode(from as string);
      pLat = fromGeo.lat;
      pLng = fromGeo.lng;
      const toGeo = await geocodingService.geocode(to as string);
      dLat = toGeo.lat;
      dLng = toGeo.lng;
    } catch (geoErr: any) {
      return res.status(400).json({ error: geoErr.message || 'Failed to geocode addresses' });
    }

    const matches = await commuteService.searchCommutes({
      pickupLat: pLat,
      pickupLng: pLng,
      dropoffLat: dLat,
      dropoffLng: dLng,
      desiredTime: (desiredTime as string) || '08:00',
      shift: (shift as 'morning' | 'evening') || 'morning',
      date: date as string | undefined,
    });

    return res.json({ matches });
  } catch (error) {
    console.error('Error searching commutes:', error);
    return res.status(500).json({ error: 'Failed to search commutes' });
  }
});

router.get('/my', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const commutes = await commuteService.getCommutes({
      authorUid: req.user!.uid,
      type: 'offer',
    });
    return res.json(commutes);
  } catch (error) {
    console.error('Error fetching my commutes:', error);
    return res.status(500).json({ error: 'Failed to fetch commutes' });
  }
});

router.get('/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const commute = await commuteService.getCommute(req.params.id);
    if (!commute) {
      return res.status(404).json({ error: 'Commute not found' });
    }
    return res.json(commute);
  } catch (error) {
    console.error('Error fetching commute:', error);
    return res.status(500).json({ error: 'Failed to fetch commute' });
  }
});

router.post('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = await userService.getUser(req.user!.uid);
    // A verified identity alone is not enough — the author must also have an
    // approved headshot so riders can see who is driving them.
    if (!user || !userService.isEligibleForMatching(user)) {
      return res.status(403).json({ error: 'Only verified executives with an approved profile photo can create commutes' });
    }

    const parsed = createCommuteSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.errors });
    }

    // Normalise schema-safe null coords to undefined so the service falls
    // back to geocoding. (The service already guards with `!= null`, this just
    // keeps the TS param type coercion-free.)
    const data = {
      ...parsed.data,
      startLat: parsed.data.startLat ?? undefined,
      startLng: parsed.data.startLng ?? undefined,
      destLat: parsed.data.destLat ?? undefined,
      destLng: parsed.data.destLng ?? undefined,
    };
    const commute = await commuteService.createCommute(req.user!.uid, data);
    return res.status(201).json(commute);
  } catch (error: any) {
    console.error('Error creating commute:', error);
    if (error.message && error.message.includes('Address not found')) {
      return res.status(400).json({ error: error.message });
    }
    return res.status(500).json({ error: 'Failed to create commute' });
  }
});

router.patch('/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const parsed = updateCommuteSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.errors });
    }

    const updates = {
      ...parsed.data,
      startLat: parsed.data.startLat ?? undefined,
      startLng: parsed.data.startLng ?? undefined,
      destLat: parsed.data.destLat ?? undefined,
      destLng: parsed.data.destLng ?? undefined,
    };
    const commute = await commuteService.updateCommute(req.params.id, req.user!.uid, updates);
    if (!commute) {
      return res.status(404).json({ error: 'Commute not found' });
    }
    return res.json(commute);
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes('Unauthorized')) {
      return res.status(403).json({ error: error.message });
    }
    console.error('Error updating commute:', error);
    return res.status(500).json({ error: 'Failed to update commute' });
  }
});

router.patch('/:id/cancel', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const commute = await commuteService.updateCommute(req.params.id, req.user!.uid, { status: 'cancelled' });
    if (!commute) {
      return res.status(404).json({ error: 'Commute not found' });
    }
    return res.json(commute);
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes('Unauthorized')) {
      return res.status(403).json({ error: error.message });
    }
    console.error('Error cancelling commute:', error);
    return res.status(500).json({ error: 'Failed to cancel commute' });
  }
});

router.delete('/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const deleted = await commuteService.deleteCommute(req.params.id, req.user!.uid);
    if (!deleted) {
      return res.status(404).json({ error: 'Commute not found' });
    }
    return res.status(204).send();
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes('Unauthorized')) {
      return res.status(403).json({ error: error.message });
    }
    console.error('Error deleting commute:', error);
    return res.status(500).json({ error: 'Failed to delete commute' });
  }
});

export default router;
