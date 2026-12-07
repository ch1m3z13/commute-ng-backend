import 'dotenv/config';
import path from 'node:path';

export const config = {
  // AppSail injects X_ZOHO_CATALYST_LISTEN_PORT and kills any instance that has
  // not bound it within ~10s. PORT stays the local/docker default.
  port: parseInt(process.env.X_ZOHO_CATALYST_LISTEN_PORT || process.env.PORT || '3001', 10),
  // Root for uploaded files: `<public>/` is served at /uploads, `<private>/`
  // holds ID documents and is only readable through an authenticated route.
  uploadsRoot: process.env.UPLOADS_ROOT || path.join(__dirname, '..', '..', 'uploads'),
  nodeEnv: process.env.NODE_ENV || 'development',
  databaseUrl: process.env.SUPABASE_DATABASE_URL || process.env.DATABASE_URL || '',
  frontendBaseUrl: process.env.FRONTEND_BASE_URL || 'http://localhost:3000',
  // Outbound email via our own SMTP engine (see services/emailService.ts).
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: parseInt(process.env.SMTP_PORT || '587', 10),
  smtpSecure: process.env.SMTP_SECURE === 'true',
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',
  smtpFrom: process.env.SMTP_FROM || 'donotreply@commuteng.com',
};
