import express from 'express';
import { errorHandler, notFoundHandler } from '../../middleware/errorHandler.js';
import { ensureUploadDirs, uploadDirs } from '../../services/fileStore.js';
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
} from '../../routes/index.js';

export function createTestApp() {
  const app = express();
  app.use(express.json());
  // Mirror the production static mount: only the public upload class is
  // reachable over HTTP, so the route tests prove the ID documents are not.
  ensureUploadDirs();
  app.use('/uploads', express.static(uploadDirs.public, { index: false, dotfiles: 'deny' }));
  app.use('/api/users', usersRouter);
  app.use('/api/commutes', commutesRouter);
  app.use('/api/rides', ridesRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/chat', chatRouter);
  app.use('/api/verification', verificationRouter);
  app.use('/api/password', passwordResetRouter);
  app.use('/api/refresh', refreshRouter);
  app.use('/api/admin', adminRouter);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
