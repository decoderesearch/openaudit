import { describe, expect, it, vi } from 'vitest';
import { isConnectionDrop, isRead, RETRY_DELAYS_MS, retryReadOnDrop } from './db-retry';

// The shape Prisma gives a driver adapter error (P2039 for a model query, P2010 for a raw one).
function dbError(sqlState: string, code = 'P2039') {
  return Object.assign(new Error(`Database error. Code: \`${sqlState}\`. Message: \`...\``), {
    code,
    meta: { driverAdapterError: { cause: { originalCode: sqlState } } },
  });
}
const severed = dbError('58000');

describe('isConnectionDrop', () => {
  it('knows a dropped connection', () => {
    expect(isConnectionDrop(severed)).toBe(true);
    expect(isConnectionDrop(dbError('57P01', 'P2010'))).toBe(true);
    expect(isConnectionDrop(dbError('08006'))).toBe(true);
    expect(isConnectionDrop(Object.assign(new Error('x'), { code: 'P1017' }))).toBe(true);
    expect(isConnectionDrop(new Error('Connection terminated unexpectedly'))).toBe(true);
  });
  it('leaves other errors alone', () => {
    expect(isConnectionDrop(dbError('23505'))).toBe(false);
    expect(isConnectionDrop(Object.assign(new Error('x'), { code: 'P2025' }))).toBe(false);
    expect(isConnectionDrop(new Error('boom'))).toBe(false);
    expect(isConnectionDrop(undefined)).toBe(false);
  });
});

describe('isRead', () => {
  it('reads model reads and SELECT raw queries', () => {
    expect(isRead('findMany', {})).toBe(true);
    expect(isRead('count', {})).toBe(true);
    expect(isRead('$queryRaw', { strings: ['SELECT ', ' FROM t'], values: [1] })).toBe(true);
    expect(isRead('$queryRawUnsafe', ['  with x as (select 1) select * from x'])).toBe(true);
  });
  it('treats writes as writes', () => {
    expect(isRead('create', {})).toBe(false);
    expect(isRead('upsert', {})).toBe(false);
    expect(isRead('$executeRaw', { strings: ['SELECT 1'] })).toBe(false);
    expect(isRead('$queryRaw', { strings: ['INSERT INTO t VALUES (', ') RETURNING n'] })).toBe(false);
    expect(isRead('$queryRaw', { strings: ['WITH x AS (UPDATE t SET a = 1 RETURNING a) SELECT * FROM x'] })).toBe(
      false,
    );
  });
});

describe('retryReadOnDrop', () => {
  const fast = [0, 0];
  it('tries a read again after a dropped connection', async () => {
    const run = vi.fn().mockRejectedValueOnce(severed).mockResolvedValueOnce('ok');
    await expect(retryReadOnDrop('findUnique', {}, run, fast)).resolves.toBe('ok');
    expect(run).toHaveBeenCalledTimes(2);
  });
  it('keeps trying through a burst of drops', async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(severed)
      .mockRejectedValueOnce(dbError('58000'))
      .mockResolvedValueOnce('ok');
    await expect(retryReadOnDrop('findUnique', {}, run, fast)).resolves.toBe('ok');
    expect(run).toHaveBeenCalledTimes(3);
  });
  it('throws the first error when every try drops', async () => {
    const run = vi.fn().mockRejectedValueOnce(severed).mockRejectedValue(dbError('58000'));
    await expect(retryReadOnDrop('findMany', {}, run, fast)).rejects.toBe(severed);
    expect(run).toHaveBeenCalledTimes(3);
  });
  it('stops at an error that is not a drop', async () => {
    const other = new Error('second');
    const run = vi.fn().mockRejectedValueOnce(severed).mockRejectedValueOnce(other);
    await expect(retryReadOnDrop('findMany', {}, run, fast)).rejects.toBe(other);
    expect(run).toHaveBeenCalledTimes(2);
  });
  it('waits longer before each later try', () => {
    expect(RETRY_DELAYS_MS.length).toBeGreaterThanOrEqual(2);
    expect(RETRY_DELAYS_MS[1]).toBeGreaterThan(RETRY_DELAYS_MS[0]);
  });
  it('does not retry a write', async () => {
    const run = vi.fn().mockRejectedValue(severed);
    await expect(retryReadOnDrop('update', {}, run)).rejects.toBe(severed);
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('does not retry other errors', async () => {
    const run = vi.fn().mockRejectedValue(dbError('23505'));
    await expect(retryReadOnDrop('findFirst', {}, run)).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
