import nodemailer, { Transporter } from 'nodemailer';
import { config } from '../config/index.js';

/**
 * Internal email engine.
 *
 * We do NOT depend on a third-party transactional email API (e.g. Resend).
 * Instead we send directly via SMTP using nodemailer, wiring the transport to
 * whatever you self-host or configure (Postfix, MailHog, SES/SMTP relay, ...).
 *
 * Transport resolution:
 *  - SMTP_HOST set   → real send through the configured SMTP server.
 *  - SMTP_HOST unset → dev fallback: log the message. The API still returns a
 *    `_debug_otp` in non-production so sign-up/OTP can be exercised locally
 *    without any mail server.
 */

export interface EmailPayload {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

let transporter: Transporter | null = null;

function getTransporter(): Transporter | null {
  if (!config.smtpHost) return null;

  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpSecure, // true for 465, false for 587 and MailHog's 1025
      auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPass } : undefined,
    });
  }

  return transporter;
}

/**
 * Send an email. Never throws — a failed send is logged so that a transient
 * SMTP outage can't block sign-up / OTP verification (the user can resend).
 */
export async function sendEmail(payload: EmailPayload): Promise<void> {
  const smtp = getTransporter();

  if (!smtp) {
    console.warn(`[Email] SMTP not configured — dev fallback (no mail sent). To: ${payload.to} | Subject: ${payload.subject}`);
    return;
  }

  try {
    await smtp.sendMail({
      from: config.smtpFrom,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[Email] Failed to send to ${payload.to}: ${message}`);
  }
}

/**
 * Send a verification OTP email from the shared donotreply address.
 */
export async function sendOtpEmail(to: string, otp: string): Promise<void> {
  await sendEmail({
    to,
    subject: 'CommuteNG Verification Code',
    text: `Your CommuteNG verification code is: ${otp}. It expires in 10 minutes.`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px;">
        <div style="text-align: center; margin-bottom: 24px;">
          <h1 style="font-size: 24px; font-weight: 700; color: #16a34a; margin: 0;">CommuteNG</h1>
        </div>
        <div style="background: #f9fafb; border-radius: 12px; padding: 24px; text-align: center; margin-bottom: 24px;">
          <p style="font-size: 14px; color: #374151; margin: 0 0 16px;">Your verification code is:</p>
          <p style="font-size: 32px; font-weight: 700; letter-spacing: 0.15em; color: #111827; margin: 0; font-family: monospace;">${otp}</p>
        </div>
        <p style="font-size: 13px; color: #6b7280; text-align: center; margin: 0;">
          This code expires in <strong>10 minutes</strong>. If you did not request this code, you can safely ignore this email.
        </p>
      </div>
    `,
  });
}
