/**
 * Abuja location seed data — hardcoded geocodes.
 * Populates the locations table with common Abuja suburbs and CBD landmarks,
 * and pre-warms the geocache for fast lookup.
 * Usage: npx tsx src/scripts/seed-abuja-locations.ts
 */

import 'dotenv/config';
import { initializeDatabase } from '../config/database.js';
import { seedAbujaLocations } from '../services/locationSeed.js';

async function seed() {
  await initializeDatabase();
  console.log('Seeding Abuja locations (hardcoded geocodes)...');
  const result = await seedAbujaLocations();
  console.log(
    `\nDone: ${result.inserted} inserted, ${result.updated} updated,` +
    ` ${result.failed} failed (of ${result.total} total)`
  );
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
