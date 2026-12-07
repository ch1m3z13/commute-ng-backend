import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createTestApp } from '../../helpers/testApp.js';
import { resetDatabase, seedUser, seedCommute } from '../../setup.js';
import { makeToken } from '../../helpers/authHelpers.js';

const app = createTestApp();

describe('GET /api/commutes', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('returns commutes for authenticated user', async () => {
    await seedUser({ uid: 'u1' });
    await seedCommute({ id: 'c1', authorUid: 'u1' });
    const token = makeToken('u1');
    const res = await request(app)
      .get('/api/commutes')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it('filters by type', async () => {
    await seedUser({ uid: 'u1' });
    await seedCommute({ id: 'c1', type: 'offer' });
    await seedCommute({ id: 'c2', type: 'request' });
    const token = makeToken('u1');
    const res = await request(app)
      .get('/api/commutes?type=offer')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
  });
});

describe('GET /api/commutes/match', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('returns 400 for missing params', async () => {
    const token = makeToken('u1');
    const res = await request(app)
      .get('/api/commutes/match')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });
});

describe('POST /api/commutes', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('returns 403 for unverified user', async () => {
    await seedUser({ uid: 'u1', verificationStatus: 'unverified' });
    const token = makeToken('u1');
    const res = await request(app)
      .post('/api/commutes')
      .set('Authorization', `Bearer ${token}`)
      .send({
        startPoint: 'Start',
        destination: 'End',
        departureTime: '08:00 AM',
        seatsAvailable: 2,
        startLat: 9.0579,
        startLng: 7.4951,
        destLat: 9.0650,
        destLng: 7.4914,
      });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/commutes/:id', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('returns commute by id', async () => {
    await seedUser({ uid: 'u1' });
    await seedCommute({ id: 'c1', authorUid: 'u1' });
    const token = makeToken('u1');
    const res = await request(app)
      .get('/api/commutes/c1')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('c1');
  });

  it('returns 404 for non-existent', async () => {
    const token = makeToken('u1');
    const res = await request(app)
      .get('/api/commutes/nonexistent')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });
});

describe('DELETE /api/commutes/:id', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('deletes commute by owner', async () => {
    await seedUser({ uid: 'u1' });
    await seedCommute({ id: 'c1', authorUid: 'u1' });
    const token = makeToken('u1');
    const res = await request(app)
      .delete('/api/commutes/c1')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(204);
  });

  it('returns 403 for non-owner', async () => {
    await seedUser({ uid: 'u1' });
    await seedCommute({ id: 'c1', authorUid: 'u1' });
    const token = makeToken('u2');
    const res = await request(app)
      .delete('/api/commutes/c1')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });
});

// ─── GET /api/commutes/match?date=… ───────────────────────────────────────────
// The route must pass the travel date through to schedule filtering and reject
// malformed dates instead of silently ignoring them.

describe('GET /api/commutes/match with a travel date', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  const baseQuery = (date?: string) => {
    const qs = new URLSearchParams({
      pickupLat: '9.0579',
      pickupLng: '7.4951',
      dropoffLat: '9.0650',
      dropoffLng: '7.4914',
      desiredTime: '08:00',
      shift: 'morning',
    });
    if (date) qs.set('date', date);
    return `/api/commutes/match?${qs.toString()}`;
  };

  it('filters a weekday-only commute out of a non-matching date', async () => {
    await seedUser({ uid: 'rider', verificationStatus: 'verified' });
    const commuteId = await seedCommute({
      authorUid: 'driver-route',
      recurring: true,
      daysOfWeek: ['monday', 'wednesday'],
    });

    const token = makeToken('rider');
    const friday = await request(app)
      .get(baseQuery('2026-12-11'))
      .set('Authorization', `Bearer ${token}`);
    expect(friday.status).toBe(200);
    expect(friday.body.matches.map((m: { commute: { id: string } }) => m.commute.id)).not.toContain(commuteId);

    const monday = await request(app)
      .get(baseQuery('2026-12-07'))
      .set('Authorization', `Bearer ${token}`);
    expect(monday.status).toBe(200);
    expect(monday.body.matches.map((m: { commute: { id: string } }) => m.commute.id)).toContain(commuteId);
  });

  it('rejects a malformed date', async () => {
    await seedUser({ uid: 'rider', verificationStatus: 'verified' });
    const res = await request(app)
      .get(baseQuery('2026-13-45'))
      .set('Authorization', `Bearer ${makeToken('rider')}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/YYYY-MM-DD/);
  });
});
