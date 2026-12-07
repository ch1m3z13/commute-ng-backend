import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import { createTestApp } from '../../helpers/testApp.js';
import { resetDatabase, seedUser } from '../../setup.js';
import { makeToken } from '../../helpers/authHelpers.js';
import { uploadDirs } from '../../../services/fileStore.js';

const app = createTestApp();

describe('GET /api/verification/status', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('returns verification status', async () => {
    await seedUser({ uid: 'u1', verificationStatus: 'unverified' });
    const token = makeToken('u1');
    const res = await request(app)
      .get('/api/verification/status')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toBeDefined();
  });
});

describe('POST /api/verification/otp/send', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('generates and stores OTP', async () => {
    await seedUser({ uid: 'u1', email: 'otp@test.com' });
    const token = makeToken('u1');
    const res = await request(app)
      .post('/api/verification/otp/send')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
  });
});

describe('POST /api/verification/otp/verify', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('returns 400 for wrong OTP', async () => {
    await seedUser({ uid: 'u1' });
    const token = makeToken('u1');
    const res = await request(app)
      .post('/api/verification/otp/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: '000000' });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/verification/id-card/submit', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('accepts a valid image upload', async () => {
    await seedUser({ uid: 'u1' });
    const token = makeToken('u1');
    const buffer = Buffer.from('fake-jpeg-data');
    const res = await request(app)
      .post('/api/verification/id-card/submit')
      .set('Authorization', `Bearer ${token}`)
      .attach('idCard', buffer, { filename: 'id.jpg', contentType: 'image/jpeg' });
    expect(res.status).toBe(200);
    expect(res.body.idCardStatus).toBe('pending_review');
  });

  it('returns 400 when no file is attached', async () => {
    await seedUser({ uid: 'u1' });
    const token = makeToken('u1');
    const res = await request(app)
      .post('/api/verification/id-card/submit')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });
});

describe('PATCH /api/verification/admin/:uid', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('returns 403 for non-admin', async () => {
    await seedUser({ uid: 'u1' });
    await seedUser({ uid: 'admin1', role: 'admin', verificationStatus: 'verified' });
    const token = makeToken('u1');
    const res = await request(app)
      .patch('/api/verification/admin/u1')
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'verified' });
    expect(res.status).toBe(403);
  });
});

// ─── GET /api/verification/id-card/:uid ───────────────────────────────────────
// The document is never served statically; only its owner or an admin may read
// it through this route.

describe('GET /api/verification/id-card/:uid', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  async function submitIdCard(uid: string): Promise<string> {
    const token = makeToken(uid);
    const res = await request(app)
      .post('/api/verification/id-card/submit')
      .set('Authorization', `Bearer ${token}`)
      .attach('idCard', Buffer.from('fake-jpeg-data'), { filename: 'id.jpg', contentType: 'image/jpeg' });
    expect(res.status).toBe(200);
    return token;
  }

  it('serves the document to its owner without caching', async () => {
    await seedUser({ uid: 'u1' });
    const token = await submitIdCard('u1');

    const res = await request(app)
      .get('/api/verification/id-card/u1')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
  });

  it('allows an admin to read it', async () => {
    await seedUser({ uid: 'u1' });
    await seedUser({ uid: 'admin1', role: 'admin', verificationStatus: 'verified' });
    await submitIdCard('u1');

    const res = await request(app)
      .get('/api/verification/id-card/u1')
      .set('Authorization', `Bearer ${makeToken('admin1')}`);

    expect(res.status).toBe(200);
  });

  it('returns 403 for another non-admin user', async () => {
    await seedUser({ uid: 'u1' });
    await seedUser({ uid: 'u2' });
    await submitIdCard('u1');

    const res = await request(app)
      .get('/api/verification/id-card/u1')
      .set('Authorization', `Bearer ${makeToken('u2')}`);

    expect(res.status).toBe(403);
  });

  it('returns 401 without a token', async () => {
    await seedUser({ uid: 'u1' });
    const res = await request(app).get('/api/verification/id-card/u1');
    expect(res.status).toBe(401);
  });

  it('returns 404 when no document is on file', async () => {
    await seedUser({ uid: 'u1' });

    const res = await request(app)
      .get('/api/verification/id-card/u1')
      .set('Authorization', `Bearer ${makeToken('u1')}`);

    expect(res.status).toBe(404);
  });
});

// ─── Static upload exposure ──────────────────────────────────────────────────
// The security property: a document written to uploads/private must not be
// retrievable at /uploads/<file>, while a headshot in uploads/public still is.

describe('static /uploads exposure', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('does not serve a submitted ID card at its /uploads path', async () => {
    await seedUser({ uid: 'expose-id' });
    const token = makeToken('expose-id');

    await request(app)
      .post('/api/verification/id-card/submit')
      .set('Authorization', `Bearer ${token}`)
      .attach('idCard', Buffer.from('fake-jpeg-data'), { filename: 'id.jpg', contentType: 'image/jpeg' });

    const [stored] = fs.readdirSync(uploadDirs.private).filter(f => f.startsWith('expose-id-'));
    expect(stored).toBeDefined();

    const res = await request(app).get(`/uploads/${stored}`);
    expect(res.status).toBe(404);
  });

  it('still serves a headshot at its /uploads path', async () => {
    await seedUser({ uid: 'expose-photo' });
    const token = makeToken('expose-photo');

    const upload = await request(app)
      .post('/api/verification/headshot')
      .set('Authorization', `Bearer ${token}`)
      .attach('headshot', Buffer.from('fake-jpeg-data'), { filename: 'face.jpg', contentType: 'image/jpeg' });
    expect(upload.status).toBe(200);

    const [stored] = fs.readdirSync(uploadDirs.public).filter(f => f.startsWith('expose-photo-'));
    expect(stored).toBeDefined();

    const res = await request(app).get(`/uploads/${stored}`);
    expect(res.status).toBe(200);
  });
});
