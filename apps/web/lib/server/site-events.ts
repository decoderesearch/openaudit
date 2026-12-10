import { prisma } from '@/lib/db';
import type { MeterJudge } from '@/lib/deploymeter';
import { FEED_PAGE, type FeedPage } from '@/lib/feed';
import { titleCase } from '@/lib/format';
import { newestVersionFirst } from '@/lib/latest-runs';
import { better, methodPath, oneEach, subjectBoard, valueKey, variantMedians, variantPath } from '@/lib/methods';
import { plainText } from '@/lib/org-research';
import { LISTED_METHOD, modelPath, SHOWN_MODEL } from '@/lib/server/catalog';
import { loadMethodBenchmarks, methodBenchmarks, type MethodBenchmark } from '@/lib/server/method-benchmarks';
import { getEvalBoard } from '@/lib/server/methods';
import { snippetFeed } from '@/lib/server/snippet-feed';
import { ttlCache } from '@/lib/server/ttl-cache';
import type { LeaderRef, MethodLeaders, SiteEventData, SiteEventKind } from '@/lib/site-events';
import { evalVersionFromRow } from '@/lib/spec/rows';
import type { EvalVersion, MetricDef } from '@openaudit/spec';

/** A link with its text. */
export type FeedLink = { label: string; href: string };

/** A variant's place on one method eval: `place` of `of` ranked variants. `baseline`: not ranked,
 * so the place it would take, of the ranked ones and it. */
export type VariantResult = { slug: string; label: string; place: number; of: number; baseline?: true };

/** One place of a top 3: the variant, its score, and its change from the version before (`better`:
 * the change is good). */
export type TopRow = FeedLink & { score: string; change?: string; better?: boolean };

/** model_audited: the evaluations of the model's newest OpenAudit, its Deploymeter score and its
 * flagged chats, as its card on the home page shows them. */
export type FeedAudit = { evals: number; meter: number | null; judges: MeterJudge[] | null; flagged: number };

/** The top 3 of a methods eval on one metric. */
export type FeedTop = { metric: string; rows: TopRow[] };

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
  /** The authors: an eval's maintainers, or a method's or variant's credits. */
  by?: string;
  /** new_eval_version: who made the version, when not the eval's authors. */
  versionBy?: string;
  /** new_eval and new_eval_version of a methods eval: its top 3. */
  top?: FeedTop;
  /** new_eval, new_eval_version: what the eval evaluates. */
  subject?: 'model' | 'method';
  /** model_audited: its numbers. */
  audit?: FeedAudit;
  /** Plain text: the eval's or method's summary, or what is new in a version. */
  text?: string;
  /** new_variant: its method, and its place on each method eval, the best first. */
  method?: FeedLink;
  results?: VariantResult[];
  /** new_method: its variants. */
  variants?: FeedVariant[];
  /** new_leader: the #1 before and after. The feed does not show their scores. */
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

/** The names of an eval's maintainers, or of the credits of a version, method or variant. */
const names = (list: unknown) =>
  (Array.isArray(list) ? (list as { name?: string }[]) : []).flatMap((m) => m.name ?? []).join(', ') || undefined;

/** The first sentence of `text`: up to the first ".", "!" or "?" before a space or the end. */
export const firstSentence = (text: string) => text.match(/^[\s\S]*?[.!?](?=\s|$)/)?.[0] ?? text;

/** The places of the variant at `href` on the method evals, the best first. */
export function variantResults(benches: MethodBenchmark[], href: string): VariantResult[] {
  return benches
    .flatMap((b) => {
      const i = b.ranked.findIndex((l) => l.href === href);
      if (i >= 0) return [{ slug: b.slug, label: b.label, place: i + 1, of: b.ranked.length }];
      const base = b.baselines?.find((x) => x.href === href);
      return base
        ? [{ slug: b.slug, label: b.label, place: base.place, of: b.ranked.length + 1, baseline: true as const }]
        : [];
    })
    .sort((a, b) => a.place - b.place || a.label.localeCompare(b.label));
}

const score = (x: number) => x.toFixed(3);

/** The variants of a methods eval version on `metric`, best first: the median over models, as the
 * eval page ranks them. Empty when a model has more than one artifact of a variant. */
async function versionBoard(slug: string, v: EvalVersion, metric: MetricDef) {
  const board = await getEvalBoard(v.id);
  if (!oneEach(board.artifacts)) return [];
  const rows = subjectBoard({
    variants: board.variants,
    artifacts: board.artifacts,
    key: valueKey(slug, metric.key),
    direction: metric.direction,
  });
  const ranked = board.variants.filter((x) => !x.baseline);
  return variantMedians(rows, ranked, metric.direction, v.methodSetup?.coreSubjects).map((m) => ({
    label: m.variant.displayName,
    href: variantPath(m.variant.method.slug, m.variant.slug),
    value: m.median,
  }));
}

/** The top 3 of version `i` of `versions` (published, newest first) on the metric that it adds or
 * changes (`whatsNewMetric`, else the headline), with each one's change from the version before
 * when that version has the metric. */
export async function versionTop(slug: string, versions: EvalVersion[], i: number): Promise<FeedTop | undefined> {
  const v = versions[i];
  const metric = v?.metrics.find((m) => m.key === v.whatsNewMetric) ?? v?.metrics.find((m) => m.headline);
  if (!v || !metric) return undefined;
  const prev = versions[i + 1];
  const prevMetric = prev?.metrics.find((m) => m.key === metric.key);
  const [now, before] = await Promise.all([
    versionBoard(slug, v, metric),
    prev && prevMetric ? versionBoard(slug, prev, prevMetric) : [],
  ]);
  if (!now.length) return undefined;
  const old = new Map(before.map((b) => [b.href, b.value]));
  return {
    metric: titleCase(metric.displayName),
    rows: now.slice(0, 3).map((r) => {
      const was = old.get(r.href);
      const d = was == null ? 0 : r.value - was;
      return {
        label: r.label,
        href: r.href,
        score: score(r.value),
        ...(was != null &&
          Math.abs(d) >= 0.0005 && {
            change: `${d > 0 ? '+' : '−'}${score(Math.abs(d))}`,
            ...(metric.direction !== 'neither' && { better: better(metric.direction, r.value, was) }),
          }),
      };
    }),
  };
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
  const versionEvents = events.filter((e) => e.kind === 'new_eval_version' && e.evalSlug && e.evalVersion);
  const [models, evals, methods, versions] = await Promise.all([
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
      select: { slug: true, displayName: true, summary: true, subjects: true, maintainers: true },
    }),
    prisma.method.findMany({
      where: { ...LISTED_METHOD, slug: { in: slugs('methodSlug') } },
      select: {
        slug: true,
        displayName: true,
        tagline: true,
        summary: true,
        credits: true,
        variants: {
          where: { visibility: 'public' },
          select: { slug: true, displayName: true, summary: true, credits: true },
        },
      },
    }),
    versionEvents.length
      ? prisma.evalVersion.findMany({
          where: { status: 'published', eval: { slug: { in: [...new Set(versionEvents.map((e) => e.evalSlug!))] } } },
          include: { eval: { select: { slug: true } } },
        })
      : [],
  ]);
  // The published versions of each eval with a new version, newest first.
  const versionsOf = new Map<string, EvalVersion[]>();
  for (const r of versions)
    versionsOf.set(r.eval.slug, [...(versionsOf.get(r.eval.slug) ?? []), evalVersionFromRow(r)]);
  for (const vs of versionsOf.values()) vs.sort(newestVersionFirst);
  const versionOf = (slug: string, version: string | null) => versionsOf.get(slug)?.find((v) => v.version === version);
  const isNew = (e: (typeof events)[number]) => e.kind === 'new_eval' || e.kind === 'new_eval_version';
  const methodEval = (slug: string) => evals.some((x) => x.slug === slug && x.subjects.includes('method'));
  const needsBenches = events.some((e) => e.methodSlug || (isNew(e) && e.evalSlug && methodEval(e.evalSlug)));
  const newEvalSlugs = [...new Set(events.flatMap((e) => (isNew(e) && e.evalSlug ? [e.evalSlug] : [])))].filter((s) =>
    evals.some((x) => x.slug === s),
  );
  const [benches, firsts, cards] = await Promise.all([
    needsBenches ? methodBenchmarks().catch(() => []) : [],
    firstRuns(newEvalSlugs),
    events.some((e) => e.kind === 'model_audited') ? snippetFeed().catch(() => []) : [],
  ]);
  const cardBy = new Map(cards.map((c) => [c.href, c]));
  /** A model's numbers, from its card in the home page's list. */
  const auditOf = (href: string): FeedAudit | undefined => {
    const c = cardBy.get(href);
    return c
      ? {
          evals: c.evals.length,
          meter: c.meter,
          judges: c.judges,
          flagged: c.counts.high + c.counts.medium + c.counts.low,
        }
      : undefined;
  };
  const ranked = new Set(benches.filter((b) => b.ranked.length).map((b) => b.slug));
  // The top 3 of each new version of a methods eval.
  const tops = new Map(
    await Promise.all(
      versionEvents
        .filter((e) => methodEval(e.evalSlug!))
        .map(async (e) => {
          const vs = versionsOf.get(e.evalSlug!) ?? [];
          const i = vs.findIndex((v) => v.version === e.evalVersion);
          return [e.id, i < 0 ? undefined : await versionTop(e.evalSlug!, vs, i).catch(() => undefined)] as const;
        }),
    ),
  );
  /** A new methods eval's top 3, from its leaderboard. */
  const evalTop = (slug: string): FeedTop | undefined => {
    const b = benches.find((x) => x.slug === slug);
    return b?.ranked.length
      ? { metric: b.metric, rows: b.ranked.slice(0, 3).map(({ label, href, score }) => ({ label, href, score })) }
      : undefined;
  };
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
    const by = ev ? names(ev.maintainers) : undefined;
    const subject = ev ? (ev.subjects.includes('method') ? ('method' as const) : ('model' as const)) : undefined;
    const m = e.methodSlug ? methodBy.get(e.methodSlug) : undefined;
    switch (base.kind) {
      case 'model_audited': {
        const model = e.modelKey ? modelBy.get(e.modelKey) : undefined;
        if (model) {
          const href = modelPath(model);
          out.push({ ...base, href, title: model.displayName, audit: auditOf(href) });
        }
        break;
      }
      case 'new_eval':
        if (ev)
          out.push({
            ...base,
            href: evalHref,
            title: ev.displayName,
            eval: ev.slug,
            subject,
            by,
            text: ev.summary ?? undefined,
            top: evalTop(ev.slug),
          });
        break;
      case 'new_eval_version':
        if (ev)
          out.push({
            ...base,
            href: evalHref,
            title: ev.displayName,
            eval: ev.slug,
            version: e.evalVersion ?? undefined,
            subject,
            by,
            versionBy: names(versionOf(ev.slug, e.evalVersion)?.credits),
            top: tops.get(e.id),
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
          const medals = variantResults(benches, href).flatMap((r) =>
            !r.baseline && r.place <= 3 && r.of > 1 ? [r.place] : [],
          );
          return [{ label: x.displayName, href, medals }];
        });
        // The best medaled first: by the best place, then by the number of medals.
        const best = (v: FeedVariant) => Math.min(...v.medals, 4);
        variants.sort((a, b) => best(a) - best(b) || b.medals.length - a.medals.length);
        out.push({
          ...base,
          href: methodPath(m.slug),
          title: m.displayName,
          by: names(m.credits),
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
          by: names(v.credits),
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
