import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import fs from 'node:fs';
import path from 'node:path';
import 'dotenv/config';

import { config } from './config/index.js';
import { initializeDatabase } from './config/database.js';
import { seedAbujaLocations } from './services/locationSeed.js';
import { ensureUploadDirs, uploadDirs } from './services/fileStore.js';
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

// Only the public upload class (headshots) is exposed. ID documents live under
// uploads/private and are never reachable over HTTP — see
// GET /api/verification/id-card/:uid, which checks owner/admin first.
ensureUploadDirs();
app.use('/uploads', express.static(uploadDirs.public, {
  index: false,
  dotfiles: 'deny',
  maxAge: '7d',
}));

// Prevent browser from caching user-specific API responses
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Set once the schema exists and the location seed has run. The port is bound
// before that work starts (see the bootstrap at the bottom); this lets probes
// distinguish "listening" from "ready to serve".
let dbReady = false;

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    db: dbReady ? 'ready' : 'initializing',
    timestamp: new Date().toISOString(),
  });
});

// Readiness gate for load balancers: 503 until the schema exists, so traffic is
// not routed to an instance that would 500 on its first query.
app.get('/health/ready', (_req, res) => {
  if (dbReady) return res.json({ status: 'ready' });
  return res.status(503).json({ status: 'initializing' });
});

// API calls that arrive before the schema exists would fail inside the query and
// surface as 500s. Answer 503 instead, so clients retry rather than report a
// server error.
app.use('/api', (_req, res, next) => {
  if (dbReady) return next();
  res.setHeader('Retry-After', '5');
  return res.status(503).json({ error: 'Starting up, please retry shortly' });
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

// ── SPA (single-origin deployment) ──────────────────────────────────────────
// On AppSail the frontend build is staged into ./public and served by this same
// process, so the app and the API share one origin: no CORS, no cookie split,
// no second container.
const spaDir = process.env.SPA_DIR || path.join(__dirname, '..', 'public');
const spaIndex = path.join(spaDir, 'index.html');

if (fs.existsSync(spaIndex)) {
  app.use(express.static(spaDir, {
    index: false,
    maxAge: '1h',
    setHeaders: (res, filePath) => {
      // Hashed bundles are immutable; index.html must never be cached.
      if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-store');
    },
  }));

  // History fallback for client-side routes; never swallow API/upload paths.
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) return next();
    return res.sendFile(spaIndex);
  });
  console.log(`[SPA] serving ${spaDir}`);
} else {
  console.log('[SPA] no build found at ./public — API only');
}

app.use(notFoundHandler);
app.use(errorHandler);

// ── Bootstrap ───────────────────────────────────────────────────────────────
// Bind the port FIRST. AppSail (and most PaaS probes) kill an instance that has
// not bound its port within ~10s, and creating the schema against a managed
// database can take much longer. Until dbReady flips, /health/ready answers 503.
const server = app.listen(config.port, () => {
  console.log(`Server listening on port ${config.port} in ${config.nodeEnv} mode`);
});

async function bootstrap(): Promise<void> {
  await initializeDatabase();
  // Seed the curated Abuja dataset (idempotent). A seed failure must not take
  // the server down — geocoding still works via Nominatim + cache fallbacks.
  await seedAbujaLocations().catch((err) => {
    console.error('Failed to seed Abuja locations:', err);
  });
  dbReady = true;
  console.log('Database ready');
}

bootstrap().catch((error) => {
  console.error('Failed to initialize database:', error);
  server.close(() => process.exit(1));
  // Never hang unhealthy if the listener refuses to close.
  setTimeout(() => process.exit(1), 5000).unref();
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    console.log(`${signal} received — closing server`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}

export default app;
