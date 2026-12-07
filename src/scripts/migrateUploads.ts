/**
 * One-off migration for the uploads split.
 *
 * Before the split, every upload (headshots AND government ID cards) landed in
 * `<backend>/uploads/` and was served publicly at /uploads/<file>. Now:
 *
 *   uploads/public/<file>   served at /uploads/<file>
 *   uploads/private/<file>  never served; read via GET /api/verification/id-card/:uid
 *
 * This moves each file referenced by the database into the right directory and
 * rewrites users.idCardUrl to a bare filename. Idempotent: safe to re-run.
 *
 *   npx tsx src/scripts/migrateUploads.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { getDb, initializeDatabase } from '../config/database.js';
import { uploadDirs, ensureUploadDirs } from '../services/fileStore.js';
import { config } from '../config/index.js';

type Row = { uid: string; photoURL: string | null; idCardUrl: string | null };

function moveIfPresent(stored: string | null, destDir: string): string | null {
  if (!stored) return null;

  const name = path.basename(stored);
  if (!name || name === '.' || name === '..') return null;

  const from = path.join(config.uploadsRoot, name);
  const to = path.join(destDir, name);

  if (fs.existsSync(to)) return name;          // already migrated
  if (!fs.existsSync(from)) return null;       // file gone; leave the row alone

  fs.renameSync(from, to);
  return name;
}

async function main() {
  ensureUploadDirs();
  await initializeDatabase();

  const rows = await getDb()
    .prepare('SELECT uid, photoURL, idCardUrl FROM users')
    .all() as Row[];

  let movedPhotos = 0;
  let movedIds = 0;

  for (const row of rows) {
    // photoURL already stores /uploads/<file>, so only the bytes move.
    if (moveIfPresent(row.photoURL, uploadDirs.public)) movedPhotos++;

    const idFile = moveIfPresent(row.idCardUrl, uploadDirs.private);
    if (idFile && idFile !== row.idCardUrl) {
      // Store just the filename now that it is not a URL.
      await getDb()
        .prepare('UPDATE users SET idCardUrl = ?, updatedAt = ? WHERE uid = ?')
        .run(idFile, new Date().toISOString(), row.uid);
      movedIds++;
    }
  }

  console.log(`[migrate-uploads] users scanned: ${rows.length}`);
  console.log(`[migrate-uploads] headshots moved to public/: ${movedPhotos}`);
  console.log(`[migrate-uploads] ID cards moved to private/: ${movedIds}`);
  console.log('[migrate-uploads] done');
  process.exit(0);
}

main().catch((err) => {
  console.error('[migrate-uploads] failed:', err);
  process.exit(1);
});
