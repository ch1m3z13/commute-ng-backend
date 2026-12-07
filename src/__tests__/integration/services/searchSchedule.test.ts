import { describe, it, expect, beforeEach } from 'vitest';
import { resetDatabase, seedUser, seedCommute } from '../../setup.js';
import { commuteService } from '../../../services/commuteService.js';

// The search endpoint accepts a travel date. Before this, the date was collected
// by the UI and ignored by the API, so a Mon/Wed driver matched on Friday.
const SEARCH_BASE = {
  pickupLat: 9.0579,
  pickupLng: 7.4951,
  dropoffLat: 9.0650,
  dropoffLng: 7.4914,
  desiredTime: '08:00',
  shift: 'morning' as const,
};

describe('searchCommutes schedule filtering', () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedUser({ uid: 'driver', verificationStatus: 'verified' });
  });

  it('only returns a recurring commute on its chosen weekdays', async () => {
    const id = await seedCommute({
      authorUid: 'driver',
      recurring: true,
      daysOfWeek: ['monday', 'wednesday'],
    });

    const monday = await commuteService.searchCommutes({ ...SEARCH_BASE, date: '2026-12-07' });
    expect(monday.map(m => m.commute.id)).toContain(id);

    const friday = await commuteService.searchCommutes({ ...SEARCH_BASE, date: '2026-12-11' });
    expect(friday.map(m => m.commute.id)).not.toContain(id);
  });

  it('only returns a dated one-off on its own date', async () => {
    const id = await seedCommute({
      authorUid: 'driver',
      recurring: false,
      commuteDate: '2026-12-09',
    });

    const sameDay = await commuteService.searchCommutes({ ...SEARCH_BASE, date: '2026-12-09' });
    expect(sameDay.map(m => m.commute.id)).toContain(id);

    const nextDay = await commuteService.searchCommutes({ ...SEARCH_BASE, date: '2026-12-10' });
    expect(nextDay.map(m => m.commute.id)).not.toContain(id);
  });

  it('keeps legacy commutes with no schedule matchable', async () => {
    const id = await seedCommute({ authorUid: 'driver' });

    const anyDay = await commuteService.searchCommutes({ ...SEARCH_BASE, date: '2026-12-11' });
    expect(anyDay.map(m => m.commute.id)).toContain(id);
  });

  it('ignores the date entirely when none is supplied', async () => {
    const id = await seedCommute({
      authorUid: 'driver',
      recurring: true,
      daysOfWeek: ['monday'],
    });

    const undated = await commuteService.searchCommutes({ ...SEARCH_BASE });
    expect(undated.map(m => m.commute.id)).toContain(id);
  });
});
