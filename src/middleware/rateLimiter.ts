import rateLimit from 'express-rate-limit';

// General sensitive operations: registration, forgot/reset password, ID-card
// upload. ~3.3 req/min still blocks scripted abuse while being forgiving of
// real users retrying a form.
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  message: { error: 'Too many attempts, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

// High-value auth endpoints: login, refresh, OTP send/verify/resend.
// ~1.3 req/min is a real deterrent against brute-force/credential-stuffing
// but leaves headroom for a human retrying login or mis-typing an OTP.
export const strictAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Too many attempts, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Chat message sending: ~20 req/min. Comfortable conversational rate that
// still stops message spam. Deliberately separate from the auth limiters so
// normal chat volume is never throttled by sign-up/login limits.
export const chatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: { error: 'Too many messages, please slow down' },
  standardHeaders: true,
  legacyHeaders: false,
});
