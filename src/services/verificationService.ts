import bcrypt from 'bcrypt';
import { randomBytes } from 'node:crypto';
import { getDb } from '../config/database.js';
import { VerificationTier } from '../models/types.js';

// ─── OTP ─────────────────────────────────────────────────────────────────────

const OTP_LENGTH = 6;
const OTP_TTL_MINUTES = 10;
const OTP_HASH_ROUNDS = 10;

export async function generateAndStoreOtp(uid: string): Promise<string> {
  const rawOtp = randomBytes(4).readUInt32BE(0).toString().padStart(OTP_LENGTH, '0').slice(0, OTP_LENGTH);
  const hashed = await bcrypt.hash(rawOtp, OTP_HASH_ROUNDS);
  const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000).toISOString();

  await getDb().prepare(
    'UPDATE users SET otpCode = @otpCode, otpExpiresAt = @otpExpiresAt WHERE uid = @uid'
  ).run({ otpCode: hashed, otpExpiresAt: expiresAt, uid });

  return rawOtp;
}

export async function verifyOtp(uid: string, rawOtp: string): Promise<boolean> {
  const row = await getDb().prepare(
    'SELECT otpCode, otpExpiresAt FROM users WHERE uid = @uid'
  ).get({ uid }) as { otpCode: string; otpExpiresAt: string } | undefined;

  if (!row || !row.otpCode || !row.otpExpiresAt) return false;
  if (new Date(row.otpExpiresAt) < new Date()) return false;

  const match = await bcrypt.compare(rawOtp, row.otpCode);
  if (!match) return false;

  // Mark email as verified and clear OTP
  await getDb().prepare(
    'UPDATE users SET emailVerified = 1, otpCode = NULL, otpExpiresAt = NULL WHERE uid = @uid'
  ).run({ uid });

  return true;
}

export async function clearOtp(uid: string): Promise<void> {
  await getDb().prepare(
    'UPDATE users SET otpCode = NULL, otpExpiresAt = NULL WHERE uid = @uid'
  ).run({ uid });
}

// ─── Tier Computation ─────────────────────────────────────────────────────────

export function computeTier(flags: {
  emailVerified: boolean;
  idCardVerified: boolean;
}): VerificationTier {
  if (flags.emailVerified && flags.idCardVerified) return 'full';
  if (flags.emailVerified) return 'basic';
  return 'basic' as VerificationTier;
}

export function toIdCardStatus(idCardVerified: boolean, idCardUrl: string | null | undefined, verificationStatus: string): 'not_submitted' | 'pending_review' | 'approved' | 'rejected' {
  if (!idCardUrl) return 'not_submitted';
  if (idCardVerified) return 'approved';
  if (verificationStatus === 'rejected') return 'rejected';
  if (verificationStatus === 'pending') return 'pending_review';
  return 'not_submitted';
}

export function toPhotoStatus(
  photoVerified: boolean | undefined,
  photoRejected: boolean | undefined,
  photoURL: string | null | undefined,
): 'not_submitted' | 'pending_review' | 'approved' | 'rejected' {
  if (!photoURL) return 'not_submitted';
  if (photoVerified) return 'approved';
  if (photoRejected) return 'rejected';
  return 'pending_review';
}

