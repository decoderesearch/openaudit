import { clientIp } from '@/lib/rate-limit';
import { allCommitmentEventsPage, commitmentEventsPage } from '@/lib/server/commitments';
import { allow, tooMany } from '@/lib/server/limits';

// More of a commitment's events (`commitment`: its slug), or of all commitments' events with no
// `commitment`, from `offset`. Public catalog data only.

export async function GET(request: Request) {
  if (!(await allow('general', 'commitment-events', clientIp(request.headers)))) return tooMany();
  const params = new URL(request.url).searchParams;
  const offset = Math.max(0, Math.floor(Number(params.get('offset')) || 0));
  const slug = params.get('commitment');
  const page = slug === null ? await allCommitmentEventsPage(offset) : await commitmentEventsPage(slug, offset);
  if (!page) return Response.json({ error: 'Not found' }, { status: 404 });
  return Response.json(page, { headers: { 'Cache-Control': 'public, max-age=300' } });
}
