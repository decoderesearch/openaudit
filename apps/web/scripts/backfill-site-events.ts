// Adds the Latest Updates events (`site_event`) of what came before the writers did. Without
// --apply, it only prints them. A second run adds nothing (each event has a unique key).
//
//   node scripts/with-env.mjs tsx scripts/backfill-site-events.ts [--apply]
//
// Dates come from the rows: a card version's publish time, an eval's or method's creation, an eval
// version's publish time. The seed's first import (up to `LAUNCH`) made most evals and versions in
// two days; those events (not the OpenAudits that admins published then) are added hidden, so the feed does not start with hundreds of items on one day. An
// admin can show one on /admin/updates. There is no history of method eval leaders, so none are added.
import { prisma } from '@/lib/db';
import {
  modelAuditedEvent,
  newEvalEvent,
  newEvalVersionEvent,
  newMethodEvent,
  newVariantEvent,
  recordSiteEvents,
  type SiteEventInput,
} from '@/lib/site-events';

const APPLY = process.argv.includes('--apply');
/** The end of the seed's first import. */
const LAUNCH = new Date('2026-10-01T00:00:00Z');
/** Variants made this soon after their method came with it. */
const WITH_METHOD_MS = 24 * 3600_000;

async function main() {
  const [cards, evals, methods] = await Promise.all([
    prisma.openAuditCard.findMany({
      select: {
        model: { select: { source: true, name: true, displayName: true } },
        versions: { where: { status: 'published', reviewedAt: { not: null } }, select: { reviewedAt: true } },
      },
    }),
    prisma.eval.findMany({
      select: {
        slug: true,
        displayName: true,
        summary: true,
        createdAt: true,
        versions: { select: { version: true, status: true, publishedAt: true, changes: true, createdAt: true } },
      },
    }),
    prisma.method.findMany({
      select: {
        slug: true,
        displayName: true,
        tagline: true,
        summary: true,
        createdAt: true,
        variants: { select: { slug: true, displayName: true, summary: true, createdAt: true } },
      },
    }),
  ]);

  const events: SiteEventInput[] = [];
  for (const c of cards) {
    const first = c.versions.map((v) => v.reviewedAt!.getTime()).sort((a, b) => a - b)[0];
    if (first !== undefined) events.push(modelAuditedEvent(c.model, new Date(first)));
  }
  for (const e of evals) {
    events.push(newEvalEvent(e, e.createdAt));
    // The first version came with the eval.
    const [, ...later] = [...e.versions].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.version.localeCompare(b.version),
    );
    for (const v of later)
      if (v.status === 'published' && v.publishedAt) events.push(newEvalVersionEvent(e, v, v.publishedAt));
  }
  for (const m of methods) {
    const start = m.createdAt.getTime();
    const late = (v: { createdAt: Date }) => v.createdAt.getTime() - start > WITH_METHOD_MS;
    events.push(
      newMethodEvent(
        m,
        m.variants.filter((v) => !late(v)),
        m.createdAt,
      ),
    );
    for (const v of m.variants.filter(late)) events.push(newVariantEvent(m, v, v.createdAt));
  }
  // A card's publish time is an admin's act, not the import's: those stay shown.
  for (const e of events) if (e.occurredAt < LAUNCH && e.kind !== 'model_audited') e.hidden = true;
  events.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());

  const have = new Set(
    (await prisma.siteEvent.findMany({ where: { key: { in: events.map((e) => e.key) } }, select: { key: true } })).map(
      (x) => x.key,
    ),
  );
  const todo = events.filter((e) => !have.has(e.key));
  const kinds = [...new Set(todo.map((e) => e.kind))];
  console.log(`${todo.length} events to add (${have.size} there already):`);
  for (const k of kinds) {
    const of = todo.filter((e) => e.kind === k);
    console.log(`  ${k}: ${of.filter((e) => !e.hidden).length} shown, ${of.filter((e) => e.hidden).length} hidden`);
  }
  console.log('\nShown:');
  for (const e of todo.filter((x) => !x.hidden))
    console.log(`  ${e.occurredAt.toISOString().slice(0, 10)} ${e.kind} ${e.key}`);
  if (!APPLY) {
    console.log('\nDry run. Add --apply to write.');
    return;
  }
  console.log(`\nAdded ${await recordSiteEvents(prisma, todo)}.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
