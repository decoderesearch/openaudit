// Retry a read once when the database connection drops under it.
//
// On Cloudflare, Hyperdrive sometimes loses its connection to the database mid-query and reports
// SQLSTATE 58000 ("Egress connection severed outside of Hyperdrive"). The pg pool drops the dead
// connection, so a second try gets a fresh one. Only reads are retried: a write may have
// committed before the connection dropped.

const READS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
]);

// Prisma: P1001 can't reach the server, P1017 the server closed the connection.
const PRISMA_CODES = new Set(['P1001', 'P1017']);
// Postgres: class 08 (connection exception), 57P01-03 (server shutting down or not ready yet),
// 58000 (system error; what Hyperdrive sends when its connection to the database is cut).
const SQLSTATE = /^(08...|57P0[123]|58000)$/;
const MESSAGES = /connection severed|connection terminated|server closed the connection|ECONNRESET|EPIPE/i;

type MaybeDbError = {
  code?: unknown;
  message?: unknown;
  meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
};

export function isConnectionDrop(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as MaybeDbError;
  if (typeof e.code === 'string' && PRISMA_CODES.has(e.code)) return true;
  const sqlState = e.meta?.driverAdapterError?.cause?.originalCode;
  if (typeof sqlState === 'string' && SQLSTATE.test(sqlState)) return true;
  return typeof e.message === 'string' && MESSAGES.test(e.message);
}

// A raw query is a read when it starts with SELECT or WITH and has no write in it.
function rawSql(args: unknown): string | undefined {
  if (Array.isArray(args)) return typeof args[0] === 'string' ? args[0] : undefined; // $queryRawUnsafe
  const strings = (args as { strings?: unknown } | null)?.strings; // $queryRaw`...`
  return Array.isArray(strings) ? strings.join(' ') : undefined;
}

export function isRead(operation: string, args: unknown): boolean {
  if (READS.has(operation)) return true;
  if (operation !== '$queryRaw' && operation !== '$queryRawUnsafe') return false;
  const sql = rawSql(args);
  return !!sql && /^\s*(select|with)\b/i.test(sql) && !/\b(insert|update|delete|merge)\b/i.test(sql);
}

// For a Prisma `$allOperations` query extension.
export async function retryReadOnDrop<T>(operation: string, args: unknown, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isRead(operation, args) || !isConnectionDrop(error)) throw error;
    try {
      return await run();
    } catch {
      throw error;
    }
  }
}
