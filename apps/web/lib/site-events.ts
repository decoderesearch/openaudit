import type { Prisma, PrismaClient } from '#prisma';

// The home page's Latest Updates (`site_event`). The writers (card publish, the seed import, the
// backfill) build events here and add them with `recordSiteEvents`, which skips an event whose
// `key` is there already, so each writer can run again. Refs are natural keys, not ids, so an
// event copies to production as it is.

export const SITE_EVENT_KINDS = [
  'model_audited',
  'new_eval',
  'new_eval_version',
  'new_method',
  'new_variant',
  'new_leader',
] as const;
export type SiteEventKind = (typeof SITE_EVENT_KINDS)[number];

/** One ranked variant of a method eval, as the leaderboards show it. */
export type LeaderRef = { label: string; href: string; score: string };

/** The data of each kind. */
export type SiteEventData = {
  /** new_eval_version: the version's changes (Markdown). */
  changes?: string;
  /** new_method: the variants that came with it (the feed shows the public ones). */
  variants?: { slug: string; label: string }[];
  /** new_leader: the eval's score column, and the #1 before and after. */
  metric?: string;
  old?: LeaderRef;
  new?: LeaderRef;
};

export type SiteEventInput = {
  key: string;
  kind: SiteEventKind;
  occurredAt: Date;
  modelKey?: string;
  evalSlug?: string;
  evalVersion?: string;
  methodSlug?: string;
  variantSlug?: string;
  title: string;
  summary?: string | null;
  data?: SiteEventData;
  hidden?: boolean;
};

type Named = { displayName: string };

export function modelAuditedEvent(m: Named & { source: string; name: string }, at: Date): SiteEventInput {
  const modelKey = `${m.source}|${m.name}`;
  return { key: `model-audited:${modelKey}`, kind: 'model_audited', occurredAt: at, modelKey, title: m.displayName };
}

export function newEvalEvent(e: Named & { slug: string; summary?: string | null }, at: Date): SiteEventInput {
  return {
    key: `eval:${e.slug}`,
    kind: 'new_eval',
    occurredAt: at,
    evalSlug: e.slug,
    title: e.displayName,
    summary: e.summary ?? null,
  };
}

/** The key of a version's event. */
export const evalVersionKey = (slug: string, version: string) => `eval-version:${slug}@${version}`;

/** A new version. Its summary is the version's `whatsNew`; the feed falls back to its changes. */
export function newEvalVersionEvent(
  e: Named & { slug: string },
  v: { version: string; changes?: string | null; whatsNew?: string | null },
  at: Date,
): SiteEventInput {
  return {
    key: evalVersionKey(e.slug, v.version),
    kind: 'new_eval_version',
    occurredAt: at,
    evalSlug: e.slug,
    evalVersion: v.version,
    title: e.displayName,
    summary: v.whatsNew ?? null,
    data: v.changes ? { changes: v.changes } : {},
  };
}

export function newMethodEvent(
  m: Named & { slug: string; tagline?: string | null; summary?: string | null },
  variants: (Named & { slug: string })[],
  at: Date,
): SiteEventInput {
  return {
    key: `method:${m.slug}`,
    kind: 'new_method',
    occurredAt: at,
    methodSlug: m.slug,
    title: m.displayName,
    summary: m.tagline ?? m.summary ?? null,
    data: { variants: variants.map((v) => ({ slug: v.slug, label: v.displayName })) },
  };
}

export function newVariantEvent(
  m: Named & { slug: string },
  v: Named & { slug: string; summary?: string | null },
  at: Date,
): SiteEventInput {
  return {
    key: `variant:${m.slug}/${v.slug}`,
    kind: 'new_variant',
    occurredAt: at,
    methodSlug: m.slug,
    variantSlug: v.slug,
    title: `${m.displayName}: ${v.displayName}`,
    summary: v.summary ?? null,
  };
}

/** The #1 of each method eval, by eval slug. */
export type MethodLeaders = Map<string, { label: string; metric: string; leader: LeaderRef }>;

/** The method evals whose #1 changed from `before` to `after`. An eval with no #1 before (a new
 * eval, or its first results) is left out: its new-eval event tells it. */
export function leaderChanges(before: MethodLeaders, after: MethodLeaders, at: Date): SiteEventInput[] {
  const out: SiteEventInput[] = [];
  for (const [slug, now] of after) {
    const was = before.get(slug);
    if (!was || was.leader.href === now.leader.href) continue;
    out.push({
      key: `leader:${slug}:${was.leader.href}>${now.leader.href}`,
      kind: 'new_leader',
      occurredAt: at,
      evalSlug: slug,
      title: now.label,
      data: { metric: now.metric, old: was.leader, new: now.leader },
    });
  }
  return out;
}

type EvalLike = Named & { id: string; slug: string; summary?: string | null };
type VersionLike = {
  id: string;
  evalId: string;
  version: string;
  status: string;
  changes?: string | null;
  whatsNew?: string | null;
};
type MethodLike = Named & { id: string; slug: string; tagline?: string | null; summary?: string | null };
type VariantLike = Named & { methodId: string; slug: string; summary?: string | null };

/**
 * The events of an eval import: each new eval, and each version that is published now (new, or a
 * draft before) of an eval that had another version already. `created`: the new evals. `written`:
 * the versions that the import creates or updates. `old`: the versions in the database before it.
 */
export function evalEvents(
  created: EvalLike[],
  written: VersionLike[],
  old: VersionLike[],
  evals: EvalLike[],
  at: Date,
): SiteEventInput[] {
  const fresh = new Set(created.map((e) => e.id));
  const before = new Map(old.map((v) => [v.id, v]));
  const out = created.map((e) => newEvalEvent(e, at));
  for (const v of written) {
    if (v.status !== 'published' || fresh.has(v.evalId) || before.get(v.id)?.status === 'published') continue;
    if (!old.some((x) => x.evalId === v.evalId && x.id !== v.id)) continue;
    const e = evals.find((x) => x.id === v.evalId);
    if (e) out.push(newEvalVersionEvent(e, v, at));
  }
  return out;
}

/** The events of a method import: each new method with its new variants, and each new variant of
 * a method that was there before. The feed shows only public ones. */
export function methodEvents(
  created: MethodLike[],
  newVariants: VariantLike[],
  methods: MethodLike[],
  at: Date,
): SiteEventInput[] {
  const fresh = new Set(created.map((m) => m.id));
  const out = created.map((m) =>
    newMethodEvent(
      m,
      newVariants.filter((v) => v.methodId === m.id),
      at,
    ),
  );
  for (const v of newVariants) {
    const m = methods.find((x) => x.id === v.methodId);
    if (m && !fresh.has(m.id)) out.push(newVariantEvent(m, v, at));
  }
  return out;
}

const toRow = (e: SiteEventInput): Prisma.SiteEventCreateManyInput => ({
  ...e,
  data: (e.data ?? {}) as Prisma.InputJsonValue,
});

/** Adds the events whose key is new. Returns how many it added. */
export async function recordSiteEvents(db: Pick<PrismaClient, 'siteEvent'>, events: SiteEventInput[]): Promise<number> {
  if (!events.length) return 0;
  const { count } = await db.siteEvent.createMany({ data: events.map(toRow), skipDuplicates: true });
  return count;
}
