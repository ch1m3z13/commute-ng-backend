import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'node:path';
import 'dotenv/config';

import { config } from './config/index.js';
import { initializeDatabase } from './config/database.js';
import { seedAbujaLocations } from './services/locationSeed.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import {
  usersRouter,
  commutesRouter,
  ridesRouter,
  notificationsRouter,
  chatRouter,
  verificationRouter,
  passwordResetRouter,
  refreshRouter,
  adminRouter,
} from './routes/index.js';

const app = express();

// The API is served behind nginx (which sets X-Forwarded-For). Without this,
// express-rate-limit throws ERR_ERL_UNEXPECTED_X_FORWARDED_FOR (400) and can't
// see individual client IPs. Trust the single immediate reverse proxy hop.
app.set('trust proxy', 1);

app.use(helmet());
const allowedOrigins = (process.env.FRONTEND_BASE_URL || 'http://localhost:3000')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

// When true (dev/LAN/multi-device testing), allow any browser origin by reflecting it
// back, instead of only the explicit allowlist. Safe because auth is Bearer-token only
// (Authorization header) — no cookies are used, so reflecting Origin cannot be abused.
// Keep this OFF in production and rely on the FRONTEND_BASE_URL allowlist.
const allowAnyOrigin = process.env.CORS_ALLOW_ANY_ORIGIN === 'true';

app.use(cors({
  origin: (origin, callback) => {
    // No Origin header = same-origin request via the nginx proxy, or a
    // non-browser client (curl, server-to-server). Not CORS-restricted.
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    if (allowAnyOrigin) return callback(null, origin);
    callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
}));
app.use(morgan('dev'));
app.use(express.json());

app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads')));

// Prevent browser from caching user-specific API responses
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.use('/api/password', passwordResetRouter);

app.use('/api/refresh', refreshRouter);

app.use('/api/users', usersRouter);
app.use('/api/commutes', commutesRouter);
app.use('/api/rides', ridesRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/chat', chatRouter);
app.use('/api/verification', verificationRouter);
app.use('/api/admin', adminRouter);

app.use(notFoundHandler);
app.use(errorHandler);

initializeDatabase().then(async () => {
  // Seed the curated Abuja dataset (idempotent). A seed failure must not take
  // the server down — geocoding still works via Nominatim + cache fallbacks.
  await seedAbujaLocations().catch((err) => {
    console.error('Failed to seed Abuja locations:', err);
  });

  app.listen(config.port, () => {
    console.log(`Server running on port ${config.port} in ${config.nodeEnv} mode`);
  });
}).catch((error) => {
  console.error('Failed to initialize database:', error);
  process.exit(1);
});


export default app;
