import { describe, it, expect } from 'vitest';
import { computeTier, toIdCardStatus } from '../../../services/verificationService.js';

describe('computeTier', () => {
  it('returns basic when no flags set', () => {
    expect(computeTier({ emailVerified: false, idCardVerified: false })).toBe('basic');
  });

  it('returns basic when only emailVerified', () => {
    expect(computeTier({ emailVerified: true, idCardVerified: false })).toBe('basic');
  });

  it('returns full when emailVerified + idCardVerified', () => {
    expect(computeTier({ emailVerified: true, idCardVerified: true })).toBe('full');
  });
});

describe('toIdCardStatus', () => {
  it('returns not_submitted when no idCardUrl', () => {
    expect(toIdCardStatus(false, null, 'unverified')).toBe('not_submitted');
    expect(toIdCardStatus(false, undefined, 'unverified')).toBe('not_submitted');
  });

  it('returns approved when idCardVerified is true', () => {
    expect(toIdCardStatus(true, 'http://example.com/id.jpg', 'verified')).toBe('approved');
  });

  it('returns rejected when verificationStatus is rejected', () => {
    expect(toIdCardStatus(false, 'http://example.com/id.jpg', 'rejected')).toBe('rejected');
  });

  it('returns pending_review when verificationStatus is pending', () => {
    expect(toIdCardStatus(false, 'http://example.com/id.jpg', 'pending')).toBe('pending_review');
  });
});
