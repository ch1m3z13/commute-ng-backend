/**
 * Seed the curated Abuja location set into the `locations` and `geocache`
 * tables. Idempotent (uses upserts), so it is safe to run on every backend
 * startup — this guarantees the local area/landmark dataset is present in any
 * environment (dev, compose, prod) so geocode can fall back to it.
 */

import { getDb } from '../config/database.js';
import { LOCATIONS } from '../data/abujaLocations.js';

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

export interface LocationSeedResult {
  total: number;
  inserted: number;
  updated: number;
  failed: number;
}

export async function seedAbujaLocations(): Promise<LocationSeedResult> {
  const db = getDb();
  let inserted = 0;
  let updated = 0;
  let failed = 0;

  for (const loc of LOCATIONS) {
    const normalized = normalizeQuery(loc.name);
    try {
      // Delete-then-insert keeps seeding exactly one row per name, independent
      // of any unique constraint on locations(displayName). This both prevents
      // duplicate rows on repeated boot-time seeding and self-heals any that
      // crept in earlier.
      await db.prepare('DELETE FROM locations WHERE displayName = ?').run(loc.name);
      await db.prepare(
        'INSERT INTO locations (displayName, lat, lng, category) VALUES (?, ?, ?, ?)'
      ).run(loc.name, loc.lat, loc.lng, loc.cat);

      await db.prepare(
        'INSERT INTO geocache (query, lat, lng, raw_json, createdAt) VALUES (?, ?, ?, ?, ?) ON CONFLICT (query) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, raw_json = EXCLUDED.raw_json, createdAt = EXCLUDED.createdAt'
      ).run(normalized, loc.lat, loc.lng, JSON.stringify({ display_name: loc.name }), new Date().toISOString());

      inserted++;
    } catch {
      failed++;
    }
  }

  // Guard against orphaned duplicates of seed names (shouldn't happen once the
  // delete-then-insert above runs, but keep the table tidy if it ever does).
  try {
    await db.prepare(
      'DELETE FROM locations a USING locations b WHERE a.displayName = b.displayName AND a.id < b.id'
    ).run();
  } catch {
    // non-fatal cleanup
  }

  return { total: LOCATIONS.length, inserted, updated, failed };
}
