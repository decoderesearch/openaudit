// The Prisma driver adapter for the scripts. DATABASE_DRIVER picks the driver:
//
//   pg         a direct Postgres connection (port 5432). The default.
//   neon-http  Neon's HTTPS driver (port 443), for a host that can reach the web only through an
//              HTTPS proxy, such as a cloud sandbox. It has no transactions, so a script that calls
//              `$transaction` (or a nested write) fails with it.
//
// With no DATABASE_DRIVER, a Neon URL uses neon-http when HTTPS_PROXY is set, and pg otherwise.
// Node's fetch goes through HTTPS_PROXY only with NODE_USE_ENV_PROXY=1, which with-env.mjs sets.
import { PrismaNeonHttp } from '@prisma/adapter-neon';
import { PrismaPg } from '@prisma/adapter-pg';

export type Driver = 'pg' | 'neon-http';

type Env = Partial<Record<string, string>>;

export function pickDriver(env: Env = process.env): Driver {
  const asked = env.DATABASE_DRIVER?.trim();
  if (asked) {
    if (asked !== 'pg' && asked !== 'neon-http') {
      throw new Error(`DATABASE_DRIVER must be pg or neon-http, not "${asked}"`);
    }
    return asked;
  }
  let host = '';
  try {
    host = new URL(env.DATABASE_URL ?? '').hostname;
  } catch {
    return 'pg';
  }
  const proxied = Boolean(env.HTTPS_PROXY || env.https_proxy);
  return host.endsWith('.neon.tech') && proxied ? 'neon-http' : 'pg';
}

export function scriptAdapter(env: Env = process.env): PrismaPg | PrismaNeonHttp {
  const connectionString = env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set');
  }
  if (pickDriver(env) === 'neon-http') {
    return new PrismaNeonHttp(connectionString, {});
  }
  return new PrismaPg({ connectionString });
}
