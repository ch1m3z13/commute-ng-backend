import { Router, Response } from 'express';
import { AuthenticatedRequest, authenticateToken } from '../middleware/auth.js';
import { userService } from '../services/userService.js';
import {
  generateAndStoreOtp,
  verifyOtp,
  clearOtp,
  computeTier,
  toIdCardStatus,
  toPhotoStatus,
} from '../services/verificationService.js';
import { sendOtpEmail } from '../services/emailService.js';
import { notificationService } from '../services/notificationService.js';
import { z } from 'zod';
import { strictAuthLimiter, authLimiter } from '../middleware/rateLimiter.js';
import multer from 'multer';
import path from 'node:path';

const storage = multer.diskStorage({
  destination: path.join(__dirname, '..', '..', 'uploads'),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    cb(null, `${(req as AuthenticatedRequest).user!.uid}-${Date.now()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    cb(null, allowed.includes(file.mimetype));
  },
});

const router = Router();

// ─── Schemas ──────────────────────────────────────────────────────────────────

const verifyOtpSchema = z.object({
  code: z.string().length(6, 'OTP must be 6 digits'),
});

// ─── GET /api/verification/status ─────────────────────────────────────────────
// Returns the user's current verification tier and step-by-step flags.

router.get('/status', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = await userService.getUser(req.user!.uid);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const emailVerified = Boolean(user.emailVerified);
    const idCardVerified = Boolean(user.idCardVerified);
    const idCardStatus = toIdCardStatus(
      idCardVerified,
      user.idCardUrl,
      user.verificationStatus ?? 'unverified',
    );

    const tier = computeTier({ emailVerified, idCardVerified });

    const photoVerified = Boolean(user.photoVerified);
    const photoStatus = toPhotoStatus(
      photoVerified,
      Boolean(user.photoRejected),
      user.photoURL ?? null,
    );

    return res.json({
      tier,
      emailVerified,
      idCardVerified,
      idCardStatus,
      photoVerified,
      photoStatus,
      photoReviewedAt: user.photoReviewedAt ?? undefined,
      rejectionReason: user.rejectionReason ?? undefined,
      isVerified: idCardVerified,
      verificationStatus: user.verificationStatus ?? 'unverified',
    });
  } catch (error) {
    console.error('Error fetching verification status:', error);
    return res.status(500).json({ error: 'Failed to fetch verification status' });
  }
});

// ─── POST /api/verification/otp/send ─────────────────────────────────────────
// Generates a 6-digit OTP and sends it to the user's registered email.

router.post('/otp/send', authenticateToken, strictAuthLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = await userService.getUser(req.user!.uid);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const otp = await generateAndStoreOtp(req.user!.uid);
    sendOtpEmail(user.email, otp).catch(err => {
      console.error('[Email] Failed to send OTP:', err.message);
    });

    return res.json({
      message: 'OTP sent',
      expiresInSeconds: 10 * 60,
      ...(process.env.NODE_ENV !== 'production' ? { _debug_otp: otp } : {}),
    });
  } catch (error) {
    console.error('Error sending OTP:', error);
    return res.status(500).json({ error: 'Failed to send OTP' });
  }
});

// ─── POST /api/verification/otp/verify ────────────────────────────────────────
// Verifies the OTP code. On success, marks emailVerified = 1.

router.post('/otp/verify', authenticateToken, strictAuthLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const parsed = verifyOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.errors });
    }

    const { code } = parsed.data;

    const valid = await verifyOtp(req.user!.uid, code);
    if (!valid) {
      return res.status(400).json({
        error: 'Invalid or expired OTP',
        details: 'The code you entered is incorrect or has expired. Request a new one.',
      });
    }

    return res.json({ message: 'Email verified', emailVerified: true });
  } catch (error) {
    console.error('Error verifying OTP:', error);
    return res.status(500).json({ error: 'Failed to verify OTP' });
  }
});

// ─── POST /api/verification/id-card/submit ────────────────────────────────────
// Uploads a government ID card image for admin review. Sets status to 'pending'.

router.post('/id-card/submit', authenticateToken, authLimiter, upload.single('idCard'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'ID card image is required. Upload a JPEG, PNG, or WebP image (max 5MB).' });
    }

    const idCardUrl = `/uploads/${file.filename}`;
    await userService.updateVerificationStatus(req.user!.uid, 'pending', { idCardUrl });

    return res.json({
      message: 'ID card submitted for review',
      idCardStatus: 'pending_review',
      verificationStatus: 'pending',
      idCardUrl,
    });
  } catch (error) {
    console.error('Error submitting ID card:', error);
    return res.status(500).json({ error: 'Failed to submit ID card' });
  }
});

// ─── POST /api/verification/headshot ─────────────────────────────────────────
// Uploads the user's profile headshot (the single photo shown on their profile).
// Stored in photoURL. Reviewed by admin alongside the ID card. This is the only
// image-of-the-user we collect — the ID card is a separate document upload.

router.post('/headshot', authenticateToken, authLimiter, upload.single('headshot'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'A profile photo is required. Upload a JPEG, PNG, or WebP image (max 5MB) of your face.' });
    }

    const photoURL = `/uploads/${file.filename}`;
    await userService.setPhotoUrl(req.user!.uid, photoURL);
    await userService.beginPhotoReview(req.user!.uid);

    return res.json({
      message: 'Profile photo submitted for review',
      photoStatus: 'pending_review',
      photoURL,
    });
  } catch (error) {
    console.error('Error submitting profile photo:', error);
    return res.status(500).json({ error: 'Failed to submit profile photo' });
  }
});

// ─── POST /api/verification/resend-otp ────────────────────────────────────────
// Re-sends the OTP if the previous one expired (clears old OTP first, then generates new).

router.post('/resend-otp', authenticateToken, strictAuthLimiter, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = await userService.getUser(req.user!.uid);
    if (!user?.email) {
      return res.status(400).json({ error: 'No email on file. Please register first.' });
    }

    await clearOtp(req.user!.uid);
    const otp = await generateAndStoreOtp(req.user!.uid);
    sendOtpEmail(user.email, otp).catch(err => {
      console.error('[Email] Failed to send OTP:', err.message);
    });

    return res.json({
      message: 'OTP resent',
      expiresInSeconds: 10 * 60,
      ...(process.env.NODE_ENV !== 'production' ? { _debug_otp: otp } : {}),
    });
  } catch (error) {
    console.error('Error resending OTP:', error);
    return res.status(500).json({ error: 'Failed to resend OTP' });
  }
});

// ─── PATCH /api/verification/admin/:uid ───────────────────────────────────────
// Admin approves or rejects a user's ID card verification.

router.patch('/admin/:uid', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const isAdmin = await userService.checkIsAdmin(req.user!.uid);
    if (!isAdmin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { uid } = req.params;
    const { status, rejectionReason } = req.body as {
      status?: string;
      rejectionReason?: string;
    };

    const validStatuses = ['pending', 'verified', 'rejected'] as const;
    if (!status || !validStatuses.includes(status as typeof validStatuses[number])) {
      return res.status(400).json({ error: 'Invalid status. Must be: pending, verified, or rejected.' });
    }

    const targetUser = await userService.getUser(uid);
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (status === 'verified') {
      // Only ever certify someone fully if we can also see their face: this
      // makes the headshot part of the verified identity, not an afterthought.
      if (!targetUser.photoURL) {
        return res.status(400).json({ error: 'Cannot verify a profile without an approved headshot. Ask the user to upload a profile photo first.' });
      }
      await userService.setIdCardVerified(uid, true);
      await userService.setPhotoVerified(uid, true);
      await userService.setRejectionReason(uid, null);
      await userService.updateVerificationStatus(uid, 'verified');
    } else if (status === 'rejected') {
      await userService.setIdCardVerified(uid, false);
      await userService.setPhotoVerified(uid, false);
      await userService.setRejectionReason(uid, rejectionReason ?? 'Your ID card could not be verified. Please submit a clearer image.');
      await userService.updateVerificationStatus(uid, 'rejected');
    } else {
      await userService.updateVerificationStatus(uid, 'pending');
    }

    // Notify the user of their verification outcome so the bell badge updates.
    if (status === 'verified' || status === 'rejected' || status === 'pending') {
      await notificationService.createVerificationNotification(
        uid,
        req.user!.uid,
        status
      ).catch(err => console.error('[Notification] Failed to notify verification:', err.message));
    }

    const updated = await userService.getUser(uid);
    return res.json(updated);
  } catch (error) {
    console.error('Error updating verification:', error);
    return res.status(500).json({ error: 'Failed to update verification' });
  }
});

export default router;
