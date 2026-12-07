import { describe, it, expect } from 'vitest';
import { weekdayOf, runsOn, schedulesOverlap } from '../../../services/matchingService.js';

// Schedule rules: a search for a date must only surface commutes that actually
// run that day. These are the pure predicates the matcher uses.
describe('weekdayOf', () => {
  it('maps ISO dates to lowercase weekday names', () => {
    expect(weekdayOf('2026-12-07')).toBe('monday');
    expect(weekdayOf('2026-12-11')).toBe('friday');
    expect(weekdayOf('2026-12-13')).toBe('sunday');
  });

  it('returns null for malformed dates', () => {
    expect(weekdayOf('not-a-date')).toBeNull();
    expect(weekdayOf('2026-13-45')).toBeNull();
  });
});

describe('runsOn', () => {
  it('matches a recurring commute only on its chosen days', () => {
    const monWed = { recurring: true, daysOfWeek: ['monday', 'wednesday'], commuteDate: null };

    expect(runsOn(monWed, 'monday', '2026-12-07')).toBe(true);
    expect(runsOn(monWed, 'friday', '2026-12-11')).toBe(false);
  });

  it('treats a recurring commute with no days chosen as every day', () => {
    expect(runsOn({ recurring: true, daysOfWeek: [] }, 'friday', '2026-12-11')).toBe(true);
  });

  it('matches a dated one-off only on its own date', () => {
    const oneOff = { recurring: false, commuteDate: '2026-12-09' };

    expect(runsOn(oneOff, 'wednesday', '2026-12-09')).toBe(true);
    expect(runsOn(oneOff, 'thursday', '2026-12-10')).toBe(false);
  });

  it('keeps legacy rows (no days, no date) matchable', () => {
    expect(runsOn({ recurring: false, commuteDate: null }, 'friday', '2026-12-11')).toBe(true);
  });
});

describe('schedulesOverlap', () => {
  it('requires a shared weekday when both sides list days', () => {
    expect(schedulesOverlap(
      { daysOfWeek: ['monday', 'wednesday'] },
      { daysOfWeek: ['wednesday', 'friday'] },
    )).toBe(true);

    expect(schedulesOverlap(
      { daysOfWeek: ['monday'] },
      { daysOfWeek: ['friday'] },
    )).toBe(false);
  });

  it('requires the same date when both sides are dated', () => {
    expect(schedulesOverlap({ commuteDate: '2026-12-09' }, { commuteDate: '2026-12-09' })).toBe(true);
    expect(schedulesOverlap({ commuteDate: '2026-12-09' }, { commuteDate: '2026-12-10' })).toBe(false);
  });

  it('treats an unspecified schedule as compatible', () => {
    expect(schedulesOverlap({}, { daysOfWeek: ['friday'] })).toBe(true);
  });
});
