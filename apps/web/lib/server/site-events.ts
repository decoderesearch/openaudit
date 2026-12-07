import { prisma } from '@/lib/db';
import { FEED_PAGE, type FeedPage } from '@/lib/feed';
import { methodPath, variantPath } from '@/lib/methods';
import { plainText } from '@/lib/org-research';
import { LISTED_METHOD, modelPath, SHOWN_MODEL } from '@/lib/server/catalog';
import { loadMethodBenchmarks, methodBenchmarks, type MethodBenchmark } from '@/lib/server/method-benchmarks';
import { ttlCache } from '@/lib/server/ttl-cache';
import type { LeaderRef, MethodLeaders, SiteEventData, SiteEventKind } from '@/lib/site-events';

/** A link with its text. */
export type FeedLink = { label: string; href: string };

/** A variant's place on one method eval: `place` of `of` ranked variants, with its score. */
export type VariantResult = { slug: string; label: string; place: number; of: number; score: string };

/** A variant of a new method, with its medals (its places in the top 3, the best first). */
export type FeedVariant = FeedLink & { medals: number[] };

/** One item of the home page's Latest Updates. `date`: YYYY-MM-DD (UTC). `title`: the model, eval
 * or method, with `href` its page; `eval` when it is an eval (for `EvalLink`). */
export type SiteFeedEntry = {
  key: string;
  kind: SiteEventKind;
  date: string;
  href: string;
  title: string;
  eval?: string;
  /** new_eval_version: the version name. */
  version?: string;
  /** Plain text: the eval's or method's summary, or what is new in a version. */
  text?: string;
  /** new_variant: its method, and its place on each method eval, the best first. */
  method?: FeedLink;
  results?: VariantResult[];
  /** new_method: its variants. */
  variants?: FeedVariant[];
  /** new_leader. */
  metric?: string;
  old?: LeaderRef;
  new?: LeaderRef;
};

/** The #1 of each method eval now, as the leaderboards rank them. Not cached: the seed import
 * reads it before and after it writes. */
export async function methodLeaders(): Promise<MethodLeaders> {
  const benches = await loadMethodBenchmarks();
  return new Map(
    benches
      .filter((b) => b.ranked.length)
      .map((b) => {
        const { label, href, score } = b.ranked[0];
        return [b.slug, { label: b.label, metric: b.metric, leader: { label, href, score } }];
      }),
  );
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** The first sentence of `text`: up to the first ".", "!" or "?" before a space or the end. */
export const firstSentence = (text: string) => text.match(/^[\s\S]*?[.!?](?=\s|$)/)?.[0] ?? text;

/** The places of the variant at `href` on the method evals, the best first. */
export function variantResults(benches: MethodBenchmark[], href: string): VariantResult[] {
  return benches
    .flatMap((b) => {
      const i = b.ranked.findIndex((l) => l.href === href);
      return i < 0
        ? []
        : [{ slug: b.slug, label: b.label, place: i + 1, of: b.ranked.length, score: b.ranked[i].score }];
    })
    .sort((a, b) => a.place - b.place || a.label.localeCompare(b.label));
}

/** The time of the first full public run (succeeded, not a re-score, not a sample run) of each
 * version of the evals `slugs`, by `slug@version`, and of each eval (its first version's), by
 * `slug`. The same runs as the model feed's (`model-feed.ts`). */
async function firstRuns(slugs: string[]): Promise<Map<string, Date>> {
  if (!slugs.length) return new Map();
  const rows = await prisma.$queryRaw<{ slug: string; version: string; first: Date }[]>`
    SELECT e.slug, v.version, min(coalesce(r."finishedAt", r."createdAt")) AS first
    FROM eval_run r JOIN eval_version v ON v.id = r."evalVersionId" JOIN eval e ON e.id = v."evalId"
    WHERE e.slug = ANY(${slugs}) AND r.status = 'succeeded' AND r.visibility = 'public'
      AND r.origin <> 'rescore' AND coalesce(jsonb_typeof(r.settings -> 'limit'), '') <> 'number'
    GROUP BY e.slug, v.version`;
  const out = new Map<string, Date>();
  for (const r of rows) {
    out.set(`${r.slug}@${r.version}`, r.first);
    const prev = out.get(r.slug);
    if (!prev || r.first < prev) out.set(r.slug, r.first);
  }
  return out;
}

/** Every event that the public sees, newest first: not hidden, and its model, eval, method and
 * variant are public. Names and a variant's places come from the rows now, so a renamed item shows
 * its new name. A version shows its `whatsNew` (the event's summary), else the first sentence of
 * its changes.
 *
 * A new eval or version shows only once it has results: at its first full public run (of any
 * version, for a new eval). A method eval with no such run (its results are the methods'
 * scorecards, with no run times) shows at the event's time once its leaderboard ranks a variant. */
async function loadSiteFeed(): Promise<SiteFeedEntry[]> {
  const events = await prisma.siteEvent.findMany({
    where: { hidden: false, occurredAt: { lte: new Date() } },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
  });
  const slugs = (k: 'evalSlug' | 'methodSlug') => [...new Set(events.flatMap((e) => e[k] ?? []))];
  const modelNames = [...new Set(events.flatMap((e) => (e.modelKey ? [e.modelKey.split('|')[1]] : [])))];
  const [models, evals, methods] = await Promise.all([
    prisma.model.findMany({
      where: {
        ...SHOWN_MODEL,
        name: { in: modelNames },
        openAuditCard: { versions: { some: { status: 'published' } } },
      },
      select: { source: true, name: true, displayName: true },
    }),
    prisma.eval.findMany({
      where: { slug: { in: slugs('evalSlug') }, visibility: 'public' },
      select: { slug: true, displayName: true, summary: true, subjects: true },
    }),
    prisma.method.findMany({
      where: { ...LISTED_METHOD, slug: { in: slugs('methodSlug') } },
      select: {
        slug: true,
        displayName: true,
        tagline: true,
        summary: true,
        variants: { where: { visibility: 'public' }, select: { slug: true, displayName: true, summary: true } },
      },
    }),
  ]);
  const isNew = (e: (typeof events)[number]) => e.kind === 'new_eval' || e.kind === 'new_eval_version';
  const methodEval = (slug: string) => evals.some((x) => x.slug === slug && x.subjects.includes('method'));
  const needsBenches = events.some((e) => e.methodSlug || (isNew(e) && e.evalSlug && methodEval(e.evalSlug)));
  const newEvalSlugs = [...new Set(events.flatMap((e) => (isNew(e) && e.evalSlug ? [e.evalSlug] : [])))].filter((s) =>
    evals.some((x) => x.slug === s),
  );
  const [benches, firsts] = await Promise.all([
    needsBenches ? methodBenchmarks().catch(() => []) : [],
    firstRuns(newEvalSlugs),
  ]);
  const ranked = new Set(benches.filter((b) => b.ranked.length).map((b) => b.slug));
  const modelBy = new Map(models.map((m) => [`${m.source}|${m.name}`, m]));
  const evalBy = new Map(evals.map((e) => [e.slug, e]));
  const methodBy = new Map(methods.map((m) => [m.slug, m]));

  /** When a new eval or version shows: see above. Null: not yet. */
  const shownAt = (e: (typeof events)[number]): Date | null => {
    if (!isNew(e) || !e.evalSlug) return e.occurredAt;
    const first = firsts.get(e.kind === 'new_eval' ? e.evalSlug : `${e.evalSlug}@${e.evalVersion}`);
    if (first) return first;
    return methodEval(e.evalSlug) && ranked.has(e.evalSlug) ? e.occurredAt : null;
  };

  const out: (SiteFeedEntry & { at: Date })[] = [];
  for (const e of events) {
    const data = e.data as SiteEventData;
    const at = shownAt(e);
    if (!at) continue;
    const base = { key: e.id, kind: e.kind as SiteEventKind, date: day(at), at };
    const ev = e.evalSlug ? evalBy.get(e.evalSlug) : undefined;
    const evalHref = `/evaluations/${e.evalSlug}`;
    const m = e.methodSlug ? methodBy.get(e.methodSlug) : undefined;
    switch (base.kind) {
      case 'model_audited': {
        const model = e.modelKey ? modelBy.get(e.modelKey) : undefined;
        if (model) out.push({ ...base, href: modelPath(model), title: model.displayName });
        break;
      }
      case 'new_eval':
        if (ev)
          out.push({ ...base, href: evalHref, title: ev.displayName, eval: ev.slug, text: ev.summary ?? undefined });
        break;
      case 'new_eval_version':
        if (ev)
          out.push({
            ...base,
            href: evalHref,
            title: ev.displayName,
            eval: ev.slug,
            version: e.evalVersion ?? undefined,
            text: e.summary ?? (data.changes ? firstSentence(plainText(data.changes)) : undefined),
          });
        break;
      case 'new_leader':
        if (ev && data.old && data.new)
          out.push({
            ...base,
            href: evalHref,
            title: ev.displayName,
            eval: ev.slug,
            metric: data.metric,
            old: data.old,
            new: data.new,
          });
        break;
      case 'new_method': {
        if (!m) break;
        const now = new Map(m.variants.map((v) => [v.slug, v]));
        const variants = (data.variants ?? []).flatMap((v) => {
          const x = now.get(v.slug);
          if (!x) return [];
          const href = variantPath(m.slug, x.slug);
          const medals = variantResults(benches, href).flatMap((r) => (r.place <= 3 && r.of > 1 ? [r.place] : []));
          return [{ label: x.displayName, href, medals }];
        });
        // The best medaled first: by the best place, then by the number of medals.
        const best = (v: FeedVariant) => Math.min(...v.medals, 4);
        variants.sort((a, b) => best(a) - best(b) || b.medals.length - a.medals.length);
        out.push({
          ...base,
          href: methodPath(m.slug),
          title: m.displayName,
          text: m.tagline ?? m.summary,
          variants,
        });
        break;
      }
      case 'new_variant': {
        const v = m?.variants.find((x) => x.slug === e.variantSlug);
        if (!m || !v) break;
        const href = variantPath(m.slug, v.slug);
        out.push({
          ...base,
          href,
          title: v.displayName,
          text: v.summary ?? undefined,
          method: { label: m.displayName, href: methodPath(m.slug) },
          results: variantResults(benches, href).filter((r) => r.of > 1),
        });
        break;
      }
    }
  }
  // Newest first, by when each shows; the same order as the query's for the same time.
  return out
    .map((x, i) => ({ x, i }))
    .sort((a, b) => b.x.at.getTime() - a.x.at.getTime() || a.i - b.i)
    .map(({ x: { at: _at, ...entry } }) => entry);
}

export const siteFeed = ttlCache(loadSiteFeed, 300_000, 'site-feed');

/** The home page's Latest Updates from `offset`, `size` at a time. */
export async function siteFeedPage(offset: number, size = FEED_PAGE): Promise<FeedPage<SiteFeedEntry>> {
  const all = await siteFeed();
  return { entries: all.slice(offset, offset + size), more: offset + size < all.length };
}

/** For the admin page: the newest events, hidden ones too. */
export function adminSiteEvents(take = 500) {
  return prisma.siteEvent.findMany({
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    take,
    select: { id: true, kind: true, occurredAt: true, title: true, evalVersion: true, hidden: true },
  });
}

/** Hides an event from the feed, or shows it again. False: no such event. */
export async function setSiteEventHidden(id: string, hidden: boolean): Promise<boolean> {
  const { count } = await prisma.siteEvent.updateMany({ where: { id }, data: { hidden } });
  return count > 0;
}
