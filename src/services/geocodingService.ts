import { getDb } from '../config/database.js';

const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org';
const USER_AGENT = 'CommuteNG/1.0 (https://commute.ng)';

export interface GeocodeResult {
  lat: number;
  lng: number;
  displayName: string;
  raw: Record<string, unknown>;
}

export interface CachedGeocode {
  lat: number;
  lng: number;
  displayName: string;
}

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

export class GeocodingService {
  private rateLimitDelay = 1100; // Nominatim: 1 req/sec max
  private lastRequestTime = 0;

  private async throttle(): Promise<void> {
    const now = Date.now();
    const elapsed = now - this.lastRequestTime;
    if (elapsed < this.rateLimitDelay) {
      await new Promise((r) => setTimeout(r, this.rateLimitDelay - elapsed));
    }
    this.lastRequestTime = Date.now();
  }

  private async getCache(query: string): Promise<CachedGeocode | null> {
    const normalized = normalizeQuery(query);
    const row = await getDb().prepare(
      'SELECT lat, lng, raw_json FROM geocache WHERE query = ?'
    ).get(normalized) as { lat: number; lng: number; raw_json?: string } | undefined;
    if (row) {
      const raw = row.raw_json ? JSON.parse(row.raw_json) as Record<string, unknown> : {};
      return { lat: row.lat, lng: row.lng, displayName: (raw.display_name as string) || '' };
    }
    return null;
  }

  private async setCache(query: string, result: GeocodeResult): Promise<void> {
    const normalized = normalizeQuery(query);
    await getDb().prepare(
      'INSERT INTO geocache (query, lat, lng, raw_json, createdAt) VALUES (?, ?, ?, ?, ?) ON CONFLICT (query) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, raw_json = EXCLUDED.raw_json, createdAt = EXCLUDED.createdAt'
    ).run(normalized, result.lat, result.lng, JSON.stringify(result.raw), new Date().toISOString());
  }

  async searchLocalLocations(query: string): Promise<GeocodeResult[]> {
    const normalized = query.trim().toLowerCase();
    const rows = await getDb().prepare(
      'SELECT displayName, lat, lng, category FROM locations WHERE displayName ILIKE ? LIMIT 5'
    ).all([`%${normalized}%`]);

    return rows.map(row => ({
      lat: row.lat as number,
      lng: row.lng as number,
      displayName: row.displayName as string,
      raw: { category: row.category },
    }));
  }

  /**
   * Live-ranked area suggestions over the curated Abuja seed set (used by the
   * client's manual-fallback picker). Users select a known area by name — they
   * never have to know coordinates. Matches are flagged approximate.
   */
  async suggestAreas(query: string, limit = 8): Promise<GeocodeResult[]> {
    const normalized = query.trim().toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!normalized) return [];
    const rows = await getDb().prepare(
      'SELECT displayName, lat, lng, category FROM locations'
    ).all() as Array<{ displayName: string; lat: number; lng: number; category?: string }>;

    return rows
      .map((row) => ({ row, score: this.scoreArea(row.displayName, normalized) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ row }) => ({
        lat: Number(row.lat),
        lng: Number(row.lng),
        displayName: row.displayName,
        raw: { matchedBy: 'local-area', approximate: true, category: row.category },
      }));
  }

  /**
   * Rank how well a local area's name matches a (normalized) query.
   * Whole-name containment scores highest (more specific = longer = better);
   * otherwise we count how many significant tokens of the area appear in the
   * query (4+ chars, e.g. ignoring words like "junction"/"abuja").
   */
  private scoreArea(name: string, normalized: string, exactBonus = 10): number {
    const simple = name.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    if (normalized.includes(name)) {
      return name.length + exactBonus;
    }
    const tokens = simple.split(' ').filter(t => t.length >= 4);
    if (tokens.length === 0) return 0;
    const hits = tokens.filter(t => normalized.includes(t)).length;
    return (hits / tokens.length) * 3;
  }

  /**
   * Fallback geocoding against the curated Abuja seed set. Finds the most
   * specific local area/district/landmark whose name appears within an
   * otherwise-unresolvable query (e.g. a local landmark not known to the
   * external geocoder). Returns an approximate area-level coordinate, flagged
   * in `raw` as approximate so callers can surface it as such.
   */
  private async findLocalAreaFallback(query: string): Promise<GeocodeResult | null> {
    const normalized = query.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const rows = await getDb().prepare(
      'SELECT displayName, lat, lng, category FROM locations'
    ).all() as Array<{ displayName: string; lat: number; lng: number; category?: string }>;

    let best: { displayName: string; lat: number; lng: number; category?: string } | null = null;
    let bestScore = 0;
    for (const row of rows) {
      const score = this.scoreArea(row.displayName, normalized);
      if (score > bestScore) { bestScore = score; best = row; }
    }

    if (!best || bestScore <= 0) return null;

    return {
      lat: Number(best.lat),
      lng: Number(best.lng),
      displayName: best.displayName,
      raw: { matchedBy: 'local-area', approximate: true, category: best.category },
    };
  }

  async geocode(query: string): Promise<GeocodeResult> {
    // 1. Check local seed locations first (instant, exact-ish substring match)
    const localResults = await this.searchLocalLocations(query);
    if (localResults.length > 0) {
      return { ...localResults[0], raw: {} };
    }

    // 2. Fallback to reactive cache
    const cached = await this.getCache(query);
    if (cached) {
      return {
        lat: cached.lat,
        lng: cached.lng,
        displayName: cached.displayName,
        raw: {},
      };
    }

    // 3. Ask Nominatim (best-effort). Abuja-area routes can be sparse and the
    //    provider can be flaky/time-out — neither should block ride creation,
    //    so on any failure we fall through to the local area fallback below.
    let nominatim: GeocodeResult | null = null;
    try {
      await this.throttle();
      const params = new URLSearchParams({
        q: query,
        format: 'json',
        limit: '1',
        countrycodes: 'ng',
        'accept-language': 'en',
        viewbox: '6.8,3.0,7.6,9.4', // Abuja bounding box (rough)
        bounded: '0',
      });
      const url = `${NOMINATIM_BASE}/search?${params.toString()}`;
      const response = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
      });
      if (!response.ok) throw new Error(`Geocoding failed: HTTP ${response.status}`);
      const data = await response.json() as Array<{ lat: string; lon: string; display_name: string; [key: string]: unknown }>;
      if (data && data.length > 0) {
        nominatim = {
          lat: parseFloat(data[0].lat),
          lng: parseFloat(data[0].lon),
          displayName: data[0].display_name,
          raw: data[0],
        };
      }
    } catch {
      // network/rate-limit failure while calling Nominatim — ignore, fall through
    }

    if (nominatim) {
      await this.setCache(query, nominatim);
      return nominatim;
    }

    // 4. Local area fallback: resolve to the closest seeded Abuja area/landmark
    const area = await this.findLocalAreaFallback(query);
    if (area) return area;

    // 5. Nothing resolvable
    throw new Error(`Address not found: "${query}". Please be more specific.`);
  }

  async autocomplete(query: string): Promise<GeocodeResult[]> {
    // 1. Search local high-value locations first (instant)
    const localResults = await this.searchLocalLocations(query);

    // 2. Best-effort remote completion from Nominatim (throttled). A flaky,
    //    blocked, or offline provider (common in dev/containerized setups) must
    //    never surface a 400 to the user — so we degrade gracefully to the
    //    local seed + area fallback, exactly like geocode() does.
    let remoteResults: GeocodeResult[] = [];
    try {
      await this.throttle();

      const params = new URLSearchParams({
        q: query,
        format: 'json',
        limit: '5',
        countrycodes: 'ng',
        'accept-language': 'en',
        viewbox: '6.8,3.0,7.6,9.4',
        bounded: '0',
      });

      const url = `${NOMINATIM_BASE}/search?${params.toString()}`;
      const response = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
      });

      if (response.ok) {
        const data = await response.json() as Array<{ lat: string; lon: string; display_name: string; [key: string]: unknown }>;
        remoteResults = (data || []).map(item => ({
          lat: parseFloat(item.lat),
          lng: parseFloat(item.lon),
          displayName: item.display_name,
          raw: item,
        }));
      }
    } catch (err) {
      console.error('[Geocoding] Autocomplete remote fetch failed, using local results:', err instanceof Error ? err.message : err);
    }

    // Merge local results with remote results, avoiding duplicates
    const combined = [...localResults];
    for (const remote of remoteResults) {
      if (!combined.some(local => local.displayName === remote.displayName)) {
        combined.push(remote);
      }
    }

    // If neither the seed nor Nominatim produced suggestions, offer the closest
    // seeded Abuja area as a final fallback so users aren't left empty-handed.
    if (combined.length === 0) {
      const area = await this.findLocalAreaFallback(query);
      if (area) combined.push(area);
    }

    return combined.slice(0, 5);
  }
}

export const geocodingService = new GeocodingService();
