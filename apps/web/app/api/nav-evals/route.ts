import { clientIp } from '@/lib/rate-limit';
import { allow, tooMany } from '@/lib/server/limits';
import { navEvals } from '@/lib/server/nav-evals';
import { PUBLIC_CACHE } from '@/lib/server/ttl-cache';

// The navbar's Evaluations menu. Public catalog data only.

export async function GET(request: Request) {
  if (!(await allow('general', 'nav-evals', clientIp(request.headers)))) return tooMany();
  return Response.json(await navEvals(), { headers: PUBLIC_CACHE });
}
