import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config/index.js';

/**
 * Upload storage layout.
 *
 *   <uploadsRoot>/public/   headshots — served statically at /uploads
 *   <uploadsRoot>/private/  government ID documents — never served statically;
 *                           read through GET /api/verification/id-card/:uid
 *
 * The split is deliberate. A headshot is public by design (it appears on every
 * ride listing and driver profile); an ID document is not, and must never be
 * reachable by anyone who knows or guesses its path.
 *
 * This module is the seam a remote store (Stratus/S3) plugs into later: routes
 * ask for a path or a stream here, never for the directory directly.
 */
export const uploadDirs = {
  public: path.join(config.uploadsRoot, 'public'),
  private: path.join(config.uploadsRoot, 'private'),
} as const;

export function ensureUploadDirs(): void {
  for (const dir of Object.values(uploadDirs)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Resolve a stored idCard value to an absolute path on disk.
 *
 * Accepts both the current bare filename and legacy `/uploads/<file>` values
 * written before the public/private split. Returns null when the value is
 * empty, escapes the uploads root, or no longer exists on disk.
 */
export function resolveIdCardPath(stored: string | null | undefined): string | null {
  if (!stored) return null;

  const name = path.basename(stored);
  if (!name || name === '.' || name === '..') return null;

  const root = path.resolve(config.uploadsRoot);
  const candidates = [
    path.join(uploadDirs.private, name),
    path.join(config.uploadsRoot, name), // legacy location, pre-split
  ];

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (!resolved.startsWith(root + path.sep)) continue;
    if (fs.existsSync(resolved)) return resolved;
  }

  return null;
}
