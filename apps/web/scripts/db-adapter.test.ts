import { describe, expect, it } from 'vitest';
import { pickDriver } from './db-adapter';

const neon = 'postgresql://u:p@ep-x-123.us-east-2.aws.neon.tech/db?sslmode=require';
const local = 'postgres://postgres:postgres@localhost:5432/openaudit_dev';

describe('pickDriver', () => {
  it('uses pg by default', () => {
    expect(pickDriver({ DATABASE_URL: local })).toBe('pg');
    expect(pickDriver({ DATABASE_URL: neon })).toBe('pg');
    expect(pickDriver({ DATABASE_URL: local, HTTPS_PROXY: 'http://127.0.0.1:1' })).toBe('pg');
  });
  it('uses neon-http for a Neon URL behind a proxy', () => {
    expect(pickDriver({ DATABASE_URL: neon, HTTPS_PROXY: 'http://127.0.0.1:1' })).toBe('neon-http');
    expect(pickDriver({ DATABASE_URL: neon, https_proxy: 'http://127.0.0.1:1' })).toBe('neon-http');
  });
  it('follows DATABASE_DRIVER', () => {
    expect(pickDriver({ DATABASE_URL: neon, HTTPS_PROXY: 'x', DATABASE_DRIVER: 'pg' })).toBe('pg');
    expect(pickDriver({ DATABASE_URL: local, DATABASE_DRIVER: 'neon-http' })).toBe('neon-http');
    expect(() => pickDriver({ DATABASE_URL: local, DATABASE_DRIVER: 'ws' })).toThrow();
  });
  it('falls back to pg for a URL it cannot read', () => {
    expect(pickDriver({})).toBe('pg');
  });
});
