import { describe, it, expect } from 'vitest';
import { assertLocalTestDatabase } from '../../setup.js';

// The suite TRUNCATEs every table, so pointing it at a remote database is a
// data-loss event, not a configuration mistake. These guard the check itself.
describe('test database guard', () => {
  it('accepts loopback hosts', () => {
    expect(() => assertLocalTestDatabase('postgresql://u:p@localhost:5433/commute_ng_test')).not.toThrow();
    expect(() => assertLocalTestDatabase('postgresql://u:p@127.0.0.1:5432/commute_ng_test')).not.toThrow();
    expect(() => assertLocalTestDatabase('postgresql://u:p@[::1]:5432/commute_ng_test')).not.toThrow();
  });

  it('refuses a managed database host', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://tsdbadmin:p@q472pjesy2.p4jmlnvmc9.tsdb.cloud.timescale.com:33157/tsdb?sslmode=require',
      ),
    ).toThrow(/Refusing/);
  });

  it('refuses the compose network hostname', () => {
    expect(() => assertLocalTestDatabase('postgresql://u:p@postgres:5432/commute_ng')).toThrow(/Refusing/);
  });

  it('refuses a non-URL value without echoing credentials', () => {
    expect(() => assertLocalTestDatabase('not-a-url')).toThrow(/not a valid URL/);
  });
});
