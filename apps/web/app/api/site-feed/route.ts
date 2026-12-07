import { FEED_PAGE } from '@/lib/feed';
import { clientIp } from '@/lib/rate-limit';
import { allow, tooMany } from '@/lib/server/limits';
import { siteFeedPage } from '@/lib/server/site-events';

// More of the home page's Latest Updates, from `offset`, `size` at a time (at most `FEED_PAGE`).
// Public catalog data only.

export async function GET(request: Request) {
  if (!(await allow('general', 'site-feed', clientIp(request.headers)))) return tooMany();
  const params = new URL(request.url).searchParams;
  const offset = Math.max(0, Math.floor(Number(params.get('offset')) || 0));
  const size = Math.min(FEED_PAGE, Math.max(1, Math.floor(Number(params.get('size')) || FEED_PAGE)));
  return Response.json(await siteFeedPage(offset, size), { headers: { 'Cache-Control': 'public, max-age=300' } });
}
