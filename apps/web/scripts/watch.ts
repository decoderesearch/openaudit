// The research watch: finds what can need a change in the research, and keeps a list to review.
// Use the dev database. With no --apply, it changes nothing. DATABASE_DRIVER picks the Postgres
// driver (scripts/db-adapter.ts): behind an HTTPS proxy, a Neon URL goes through the HTTPS driver.
//
//   pnpm research:watch check [--only incidents,pages,models] [--days 30] [--apply]
//   pnpm research:watch triage [--all] [--apply]
//   pnpm research:watch list [--kind incident|commitment|model] [--status new|skipped|done|all]
//   pnpm research:watch add --kind <kind> --title <text> (--url <url> | --key <key>) [--org <slug>] [--note <text>] [--apply]
//   pnpm research:watch set <id or key> --status new|skipped|done --reason <text> [--apply]
//   pnpm research:watch rescope [--org <slug>] [--limit <n>]
//   pnpm research:watch digest [--kind incident,commitment,model] [--hours 24] [--email]
//   pnpm research:watch draft [<id>] [--all] [--apply]
//   pnpm research:watch edit <id> [--change <n>] --file <path or -> [--apply]
//   pnpm research:watch approve <id> --change <n> [--apply] [--no-import]
//   pnpm research:watch reject <id> [--change <n>] [--reason <text>] [--apply]
//
// check: the labs' incident, threat and news pages (incidents), safety framework pages (pages, for
// commitments), and OpenRouter models made in the last --days days (models). An incident whose URL
// the research cites is not new. An item that it lists once does not show again; `set` closes it.
// triage: sorts the new incident items with the scope rules of data/seed/org-research-prompt.md
// (in, out, unsure, or an update of an incident that we have). It skips the items that are out.
// --all: also the items that have a triage. The models are the `incident_triage` role.
// list: the items to review. add: an item that an agent found (for example in the news).
// digest: the new items of the last --hours hours, and the pages that did not load. With --email,
// it sends them to RESEARCH_WATCH_DIGEST_TO through Resend (RESEARCH_WATCH_RESEND_KEY).
// rescope: checks the incidents in data/seed/orgs with the scope rules, and lists the ones that
// are out or unsure. It changes nothing. It writes all replies to data/cache/watch/rescope.json.
// draft: the `research_drafter` models draft the changes of each new incident item (triage in or
// update) and each new commitment item, in the seed format. --all: also items with a draft. A draft
// with no changes closes its item (skipped, with the drafter's note). When a page does not load, the
// watch reads its archive.org copy, or else pages of other outlets on the story (the `source_finder`
// models search for them). With no page that it can read, the item is skipped, with what it tried.
// triage does the same for an item that it is unsure of because the page did not load.
// `list --status skipped` shows these, and `set <id> --status new` opens one again.
// edit: replaces change <n> (from 0) with the JSON in the file, or adds it with no --change.
// approve: writes change <n> into its seed file, then imports the research and commitments into
// this database. reject: closes a change, or with no --change, each open change of the item.
// The admin page /admin/sync runs these commands.
import { Prisma, PrismaClient } from '#prisma';
import { lab, roleModels } from '@/lib/model-ladders';
import schema from '@openaudit/spec/schema.json' with { type: 'json' };
import addFormats from 'ajv-formats';
import Ajv2020 from 'ajv/dist/2020.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resend } from 'resend';
import { crossProblems, parseCommitment } from './commitments';
import { scriptAdapter } from './db-adapter';
import { missingParts, pageText } from './incident-sources';
import { askModel, json, searchWeb, usage } from './llm';
import { parseResearch, researchOrganization } from './org-research';
import {
  applyChange,
  archiveCopy,
  commitmentDraftSystem,
  decidedStatus,
  emptyDraftStatus,
  foundUrls,
  incidentDraftSystem,
  pageRead,
  parseChange,
  parseDraft,
  sourceSearchPrompt,
  unreadCitations,
  type Change,
  type Checked,
  type Draft,
} from './research-draft';
import {
  citedUrls,
  digestEmail,
  INCIDENT_INDEXES,
  indexLinks,
  linkWords,
  newModels,
  normUrl,
  pageHash,
  parseTriage,
  rescopeSystem,
  scopeRules,
  textChange,
  triageModels,
  triageSystem,
  WATCH_PAGES,
  type Candidate,
  type RouterModel,
  type Triage,
  type WatchKind,
} from './watch-sources';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const KINDS: WatchKind[] = ['incident', 'commitment', 'model'];
const STATUSES = ['new', 'skipped', 'done'];
/** Characters of a page that the triage reads. */
const TRIAGE_TEXT = 12_000;
/** Characters of a page, and of a page change, that a draft reads. A long framework PDF fits. */
const DRAFT_TEXT = 250_000;
/** Characters of each page, and pages, that a draft reads when the item's own page does not load. */
const OTHER_TEXT = 40_000;
const OTHER_PAGES = 3;
const CHANGE_TEXT = 20_000;

const argv = process.argv.slice(2);
const command = argv[0];
const apply = argv.includes('--apply');
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i > 0 ? argv[i + 1] : undefined;
};

const prisma = new PrismaClient({ adapter: scriptAdapter() });

async function get(url: string): Promise<{ bytes: Buffer; type: string }> {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { bytes: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') ?? '' };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A page's text. A PDF needs `pdftotext`; with no `pdftotext`, the text is undefined. */
function textOf({ bytes, type }: { bytes: Buffer; type: string }, url: string): string | undefined {
  if (!type.includes('pdf') && bytes.subarray(0, 5).toString() !== '%PDF-')
    return pageText(bytes.toString('utf8'), url).text;
  const dir = mkdtempSync(join(tmpdir(), 'watch-'));
  try {
    writeFileSync(join(dir, 'doc.pdf'), bytes);
    return execFileSync('pdftotext', ['-enc', 'UTF-8', join(dir, 'doc.pdf'), '-'], { maxBuffer: 1 << 28 }).toString(
      'utf8',
    );
  } catch {
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const seedFiles = (dir: string) =>
  readdirSync(join(ROOT, 'data/seed', dir))
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ slug: f.replace(/\.json$/, ''), text: readFileSync(join(ROOT, 'data/seed', dir, f), 'utf8') }));

/** Each URL that the research cites, in the database and in the seed files. */
async function researchUrls(): Promise<Set<string>> {
  const rows = await Promise.all([
    prisma.orgIncident.findMany({ select: { sources: true } }),
    prisma.orgIncidentEvent.findMany({ select: { sources: true } }),
    prisma.orgDeparture.findMany({ select: { sources: true, quoteUrl: true } }),
    prisma.orgCommitmentEvent.findMany({ select: { sources: true, quoteUrl: true } }),
  ]);
  const seeds = [...seedFiles('orgs'), ...seedFiles('commitments')].map((f) => f.text);
  return citedUrls([...rows.flat().map((r) => JSON.stringify(r)), ...seeds]);
}

/** Each organization's slug, by its slug or a slug alias. */
async function orgSlugs(): Promise<Map<string, string>> {
  const orgs = await prisma.organization.findMany({
    where: { slug: { not: 'unknown' } },
    select: { slug: true, slugAliases: true },
  });
  return new Map(orgs.flatMap((o) => [o.slug, ...o.slugAliases].map((s): [string, string] => [s, o.slug])));
}

async function incidentCandidates(cited: Set<string>, slugOf: Map<string, string>, errors: string[]) {
  const out: Candidate[] = [];
  for (const s of INCIDENT_INDEXES) {
    try {
      const html = (await get(s.url)).bytes.toString('utf8');
      const links = indexLinks(html, s.url, s.link);
      if (!links.length) errors.push(`${s.url}: no post links (the page changed?)`);
      for (const l of links) {
        if (cited.has(normUrl(l.url)) || !(s.filter ?? []).every((f) => f.test(linkWords(l)))) continue;
        out.push({
          kind: 'incident',
          key: normUrl(l.url),
          org: slugOf.get(s.org),
          title: l.text || l.url,
          url: l.url,
          source: s.url,
        });
      }
    } catch (e) {
      errors.push(`${s.url}: ${errorText(e)}`);
    }
  }
  return out;
}

type PageUpdate = {
  url: string;
  label: string;
  org?: string;
  hash?: string;
  text?: string;
  error?: string;
  changed: boolean;
};

async function pageCandidates(slugOf: Map<string, string>, errors: string[]) {
  const old = new Map((await prisma.watchPage.findMany()).map((p) => [p.url, p]));
  const candidates: Candidate[] = [];
  const pages: PageUpdate[] = [];
  for (const p of WATCH_PAGES) {
    const org = slugOf.get(p.org);
    const before = old.get(p.url);
    try {
      const res = await get(p.url);
      const text = textOf(res, p.url);
      const hash = text === undefined ? pageHash(res.bytes.toString('base64')) : pageHash(text);
      const changed = !!before?.hash && before.hash !== hash;
      pages.push({ url: p.url, label: p.label, org, hash, text, changed });
      if (!changed) continue;
      const diff = text !== undefined && before?.text ? textChange(before.text, text) : undefined;
      const note = diff
        ? [diff.added && `Added:\n${diff.added}`, diff.removed && `Removed:\n${diff.removed}`]
            .filter(Boolean)
            .join('\n\n')
        : 'The file changed (no text to compare).';
      candidates.push({
        kind: 'commitment',
        key: `${normUrl(p.url)}#${hash.slice(0, 12)}`,
        org,
        title: `${p.label} changed`,
        url: p.url,
        note,
        source: 'pages',
      });
    } catch (e) {
      errors.push(`${p.url} (${p.label}): ${errorText(e)}`);
      pages.push({ url: p.url, label: p.label, org, error: errorText(e), changed: false });
    }
  }
  return { candidates, pages };
}

async function modelCandidates(days: number, slugOf: Map<string, string>, errors: string[]) {
  const models = await prisma.model.findMany({
    select: { name: true, aliases: true, organization: { select: { slug: true } } },
  });
  const seed = JSON.parse(readFileSync(join(ROOT, 'data/seed/system_cards.json'), 'utf8')) as {
    models: { id: string; aliases?: string[] }[];
  };
  const overrides = JSON.parse(readFileSync(join(ROOT, 'apps/web/lib/runs/route-overrides.json'), 'utf8')) as Record<
    string,
    { model?: string } | null
  >;
  const known = new Set(
    [
      ...models.flatMap((m) => [m.name, ...m.aliases]),
      ...seed.models.flatMap((m) => [m.id, ...(m.aliases ?? [])]),
      ...Object.values(overrides).flatMap((o) => (o?.model ? [o.model] : [])),
    ].map((n) => n.toLowerCase()),
  );
  // The most common organization of each id prefix.
  const counts = new Map<string, Map<string, number>>();
  for (const m of models) {
    const prefix = m.name.split('/')[0].toLowerCase();
    const c = counts.get(prefix) ?? new Map<string, number>();
    c.set(m.organization.slug, (c.get(m.organization.slug) ?? 0) + 1);
    counts.set(prefix, c);
  }
  const prefixOrg = new Map([...counts].map(([p, c]) => [p, [...c].sort((a, b) => b[1] - a[1])[0][0]]));
  for (const [alias, slug] of slugOf) if (!prefixOrg.has(alias)) prefixOrg.set(alias, slug);
  try {
    const list = JSON.parse((await get('https://openrouter.ai/api/v1/models')).bytes.toString('utf8')) as {
      data: RouterModel[];
    };
    return newModels(list.data, known, prefixOrg, new Date(Date.now() - days * 86_400_000));
  } catch (e) {
    errors.push(`OpenRouter models: ${errorText(e)}`);
    return { candidates: [], untracked: 0 };
  }
}

type Shown = { id: string; kind: string; key: string; title: string; status: string; triage?: unknown } & Partial<
  Record<'org' | 'url' | 'note' | 'reason', string | null>
>;

const triageLine = (t: Triage & { model?: string }) =>
  `triage: ${t.decision}${t.update ? ` (${t.update})` : ''}${t.kind ? `, kind ${t.kind}` : ''}: ${t.reason}${t.model ? ` [${t.model}]` : ''}`;

function printItems(items: Shown[]) {
  for (const kind of KINDS) {
    const of = items.filter((i) => i.kind === kind);
    if (!of.length) continue;
    console.log(`\n## ${kind} (${of.length})`);
    for (const i of of) {
      console.log(`- [${i.org ?? '?'}] ${i.title}`);
      console.log(`  ${i.url ?? i.key}`);
      if (i.url && normUrl(i.url) !== i.key && i.key !== i.url) console.log(`  key: ${i.key}`);
      console.log(`  id: ${i.id}${i.status !== 'new' ? ` · ${i.status}${i.reason ? `: ${i.reason}` : ''}` : ''}`);
      if (i.triage) console.log(`  ${triageLine(i.triage as Triage)}`);
      if (i.note) console.log(i.note.replace(/^/gm, '    '));
    }
  }
}

async function check() {
  const only = new Set((opt('only') ?? 'incidents,pages,models').split(','));
  const days = Number(opt('days') ?? 30);
  const errors: string[] = [];
  const [cited, slugOf, existing] = await Promise.all([
    researchUrls(),
    orgSlugs(),
    prisma.watchItem.findMany({ select: { id: true, kind: true, key: true, url: true, note: true, status: true } }),
  ]);
  const seen = new Set(existing.map((i) => `${i.kind} ${i.key}`));
  const found: Candidate[] = [];
  let pages: PageUpdate[] = [];
  let untracked = 0;
  if (only.has('incidents')) found.push(...(await incidentCandidates(cited, slugOf, errors)));
  if (only.has('pages')) {
    const r = await pageCandidates(slugOf, errors);
    found.push(...r.candidates);
    pages = r.pages;
  }
  if (only.has('models')) {
    const r = await modelCandidates(days, slugOf, errors);
    found.push(...r.candidates);
    untracked = r.untracked;
  }
  const fresh = [
    ...new Map(found.filter((c) => !seen.has(`${c.kind} ${c.key}`)).map((c) => [`${c.kind} ${c.key}`, c])).values(),
  ];
  // An incident is done when the research cites its URL or a link in its note.
  const cite = existing.filter(
    (i) =>
      i.kind === 'incident' &&
      i.status === 'new' &&
      [i.key, ...citedUrls([i.url ?? '', i.note ?? ''])].some((u) => cited.has(u)),
  );

  console.log(`# Research watch${apply ? '' : ' (dry run)'}`);
  console.log(`New: ${fresh.length}. Now cited, so done: ${cite.length}.`);
  const firstPages = pages.filter((p) => p.hash && !p.changed).length;
  if (only.has('models')) console.log(`OpenRouter models of organizations that we do not track: ${untracked}.`);
  if (only.has('pages'))
    console.log(
      `Pages checked: ${pages.length}, changed: ${pages.filter((p) => p.changed).length}, same or first fetch: ${firstPages}.`,
    );
  printItems(fresh.map((c) => ({ ...c, id: '(new)', status: 'new' })));
  if (errors.length) console.log(`\n## Errors\n${errors.map((e) => `- ${e}`).join('\n')}`);
  if (!apply) return;

  await prisma.watchItem.createMany({
    data: fresh.map((c) => ({
      kind: c.kind,
      key: c.key,
      org: c.org,
      title: c.title,
      url: c.url,
      note: c.note,
      source: c.source,
    })),
    skipDuplicates: true,
  });
  if (cite.length) {
    await prisma.watchItem.updateMany({
      where: { id: { in: cite.map((i) => i.id) } },
      data: { status: 'done', reason: 'The research cites it.' },
    });
  }
  const now = new Date();
  for (const p of pages) {
    const keep = { url: p.url, label: p.label, org: p.org ?? null, checkedAt: now };
    const data = p.error
      ? { ...keep, error: p.error }
      : { ...keep, hash: p.hash, text: p.text ?? null, error: null, ...(p.changed ? { changedAt: now } : {}) };
    await prisma.watchPage.upsert({ where: { url: p.url }, create: data, update: data });
  }
  console.log(`\nSaved ${fresh.length} items and ${pages.length} pages.`);
}

const rules = () => scopeRules(readFileSync(join(ROOT, 'data/seed/org-research-prompt.md'), 'utf8'));

/** The triage of `text` by the `incident_triage` models. A bad reply gets one more try. */
async function sortText(org: string | undefined, system: string, text: string, allowUpdate: boolean) {
  const models = triageModels(org, roleModels('incident_triage'), lab);
  for (let attempt = 1; ; attempt++) {
    const reply = await askModel(models, system, [{ type: 'text', text }], 8000, true);
    try {
      return { ...parseTriage(json(reply.text), allowUpdate), model: reply.model };
    } catch (e) {
      if (attempt >= 2) throw e;
    }
  }
}

async function triage() {
  const system = triageSystem(rules());
  const all = argv.includes('--all');
  const items = (await prisma.watchItem.findMany({ where: { kind: 'incident', status: 'new' } })).filter(
    (i) => all || !i.triage,
  );
  console.log(`# Research watch triage${apply ? '' : ' (dry run)'}: ${items.length} items`);
  const slugOf = await orgSlugs();
  for (const i of items) {
    const org = i.org ? (slugOf.get(i.org.toLowerCase()) ?? i.org) : null;
    const page = await pageOf(i.url);
    const known = org
      ? await prisma.orgIncident.findMany({
          where: { organization: { slug: org } },
          select: { slug: true, title: true, date: true },
          orderBy: { date: 'asc' },
        })
      : [];
    const textWith = (pageText: string, line?: string | false) =>
      [
        `Organization: ${org ?? 'unknown'}`,
        `Title: ${i.title}`,
        `URL: ${i.url ?? i.key}`,
        i.note && `Note: ${i.note}`,
        `Incidents of the organization that we have (slug: title, date):\n${known.map((k) => `- ${k.slug}: ${k.title}, ${k.date}`).join('\n') || '(none)'}`,
        line,
        `Text of the page:\n${pageText.slice(0, TRIAGE_TEXT)}`,
      ]
        .filter(Boolean)
        .join('\n\n');
    let t: Triage & { model: string; at: string };
    let closed: { status: string; reason: string } | undefined;
    try {
      t = { ...(await sortText(org ?? undefined, system, textWith(page), true)), at: new Date().toISOString() };
      if (t.decision === 'unsure' && !pageRead(page, Infinity)) {
        const s = await sourceOf(i, page);
        if (s.read.length)
          t = {
            ...(await sortText(org ?? undefined, system, textWith(s.page, otherLine(s)), true)),
            at: new Date().toISOString(),
          };
        else closed = { status: 'skipped', reason: `Triage: ${unreadNote(s)}` };
      }
      if (t.decision === 'out') closed = { status: 'skipped', reason: `Triage: ${t.reason}` };
    } catch (e) {
      console.log(`\n- [${i.org ?? '?'}] ${i.title}\n  error: ${errorText(e)}`);
      continue;
    }
    console.log(`\n- [${i.org ?? '?'}] ${i.title}\n  ${i.url ?? i.key}\n  ${triageLine(t)}`);
    if (closed) console.log(`  skipped: ${closed.reason}`);
    if (!apply) continue;
    await prisma.watchItem.update({
      where: { id: i.id },
      data: {
        triage: t,
        ...closed,
      },
    });
  }
  console.log(`\nusage: ${JSON.stringify(usage)}`);
}

type SeedIncident = {
  slug: string;
  title: string;
  date: string;
  severity: string;
  primaryCategory: string;
  categories?: string[];
  summary?: string;
  description?: string;
  sources?: (string | { url: string; title?: string; publisher?: string })[];
  timeline?: { date: string; title: string }[];
};

async function rescope() {
  const system = rescopeSystem(rules());
  const only = opt('org');
  const limit = Number(opt('limit') ?? Infinity);
  const incidents = seedFiles('orgs')
    .filter((f) => !only || f.slug === only)
    .flatMap((f) =>
      ((JSON.parse(f.text) as { incidents?: SeedIncident[] }).incidents ?? []).map((i) => ({ org: f.slug, i })),
    )
    .slice(0, limit);
  console.log(`# Rescope: ${incidents.length} incidents (no changes)`);
  const results: { org: string; slug: string; title: string; triage?: Triage & { model: string }; error?: string }[] =
    [];
  const queue = [...incidents];
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { org, i } = next;
      const sources = (i.sources ?? [])
        .slice(0, 6)
        .map((s) => (typeof s === 'string' ? s : [s.publisher, s.title, s.url].filter(Boolean).join(' · ')));
      const text = [
        `Organization: ${org}`,
        `Title: ${i.title}`,
        `Date: ${i.date} · Severity: ${i.severity} · Category: ${i.primaryCategory}${i.categories?.length ? ` (${i.categories.join(', ')})` : ''}`,
        i.summary && `Summary: ${i.summary}`,
        i.description && `Description: ${i.description}`,
        sources.length && `Sources:\n${sources.map((s) => `- ${s}`).join('\n')}`,
        i.timeline?.length &&
          `Timeline:\n${i.timeline
            .slice(0, 10)
            .map((e) => `- ${e.date}: ${e.title}`)
            .join('\n')}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      try {
        results.push({ org, slug: i.slug, title: i.title, triage: await sortText(org, system, text, false) });
      } catch (e) {
        results.push({ org, slug: i.slug, title: i.title, error: errorText(e) });
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  results.sort((a, b) => `${a.org}/${a.slug}`.localeCompare(`${b.org}/${b.slug}`));
  const dir = join(ROOT, 'data/cache/watch');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'rescope.json'), `${JSON.stringify(results, null, 2)}\n`);
  for (const decision of ['out', 'unsure'] as const) {
    const of = results.filter((r) => r.triage?.decision === decision);
    console.log(`\n## ${decision} (${of.length})`);
    for (const r of of) console.log(`- ${r.org}/${r.slug}: ${r.title}\n  ${r.triage!.reason} [${r.triage!.model}]`);
  }
  const errors = results.filter((r) => r.error);
  if (errors.length)
    console.log(`\n## Errors (${errors.length})\n${errors.map((r) => `- ${r.org}/${r.slug}: ${r.error}`).join('\n')}`);
  console.log(
    `\nIn: ${results.filter((r) => r.triage?.decision === 'in').length}. Replies: data/cache/watch/rescope.json`,
  );
  console.log(`usage: ${JSON.stringify(usage)}`);
}

async function list() {
  const status = opt('status') ?? 'new';
  const kind = opt('kind');
  const items = await prisma.watchItem.findMany({
    where: { ...(status === 'all' ? {} : { status }), ...(kind ? { kind } : {}) },
    orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }],
  });
  console.log(`# Research watch: ${items.length} ${status === 'all' ? '' : `${status} `}items`);
  printItems(items);
}

async function add() {
  const kind = opt('kind') as WatchKind | undefined;
  const title = opt('title');
  const url = opt('url');
  const key = opt('key') ?? (url ? normUrl(url) : undefined);
  if (!kind || !KINDS.includes(kind) || !title || !key)
    throw new Error('add needs --kind (incident, commitment or model), --title, and --url or --key');
  if (kind === 'incident' && url && (await researchUrls()).has(normUrl(url))) {
    console.log(`The research cites ${url} already. Nothing to add.`);
    return;
  }
  const same = await prisma.watchItem.findUnique({ where: { kind_key: { kind, key } } });
  if (same) {
    console.log(`The list has it already: ${same.id} (${same.status}).`);
    return;
  }
  const given = opt('org');
  const org = given === undefined || given === 'unknown' ? given : (await orgSlugs()).get(given.toLowerCase());
  if (given !== undefined && !org) throw new Error(`No organization with the slug or slug alias ${given}`);
  console.log(`${apply ? 'Added' : 'Would add'}: [${kind}] ${title} (${key})`);
  if (apply)
    await prisma.watchItem.create({
      data: { kind, key, title, url, org, note: opt('note'), source: 'agent' },
    });
}

async function set() {
  const ref = argv[1];
  const status = opt('status');
  const reason = opt('reason');
  if (!ref || ref.startsWith('--') || !status || !STATUSES.includes(status))
    throw new Error('set needs <id or key> and --status new|skipped|done');
  if (status !== 'new' && !reason) throw new Error('set needs --reason for skipped or done');
  const isId = /^[0-9a-f-]{36}$/.test(ref);
  const items = await prisma.watchItem.findMany({ where: isId ? { id: ref } : { key: { in: [ref, normUrl(ref)] } } });
  if (!items.length) throw new Error(`No item with id or key ${ref}`);
  for (const i of items) console.log(`${apply ? 'Set' : 'Would set'} ${i.kind} ${i.key}: ${i.status} -> ${status}`);
  if (apply)
    await prisma.watchItem.updateMany({
      where: { id: { in: items.map((i) => i.id) } },
      data: { status, reason: status === 'new' ? null : reason },
    });
}

async function digest() {
  const kinds = (opt('kind') ?? KINDS.join(',')).split(',');
  const since = new Date(Date.now() - Number(opt('hours') ?? 24) * 3_600_000);
  const [items, pages, open] = await Promise.all([
    prisma.watchItem.findMany({
      where: { kind: { in: kinds }, status: 'new', createdAt: { gte: since } },
      orderBy: { createdAt: 'asc' },
    }),
    kinds.includes('commitment')
      ? prisma.watchPage.findMany({ where: { error: { not: null }, checkedAt: { gte: since } } })
      : [],
    prisma.watchItem.count({ where: { kind: { in: kinds }, status: 'new' } }),
  ]);
  const failed = pages.map((p) => ({ label: p.label, url: p.url, error: p.error ?? '' }));
  const email = digestEmail(items, failed, open);
  console.log(`# ${email.subject}\n\n${email.text}`);
  if (!argv.includes('--email')) return;
  const key = process.env.RESEARCH_WATCH_RESEND_KEY;
  const to = process.env.RESEARCH_WATCH_DIGEST_TO;
  if (!key || !to) throw new Error('digest --email needs RESEARCH_WATCH_RESEND_KEY and RESEARCH_WATCH_DIGEST_TO');
  const { error } = await new Resend(key).emails.send({
    from: 'OpenAudit Research Watch <watch@mail.openaudit.com>',
    to: to.split(',').map((a) => a.trim()),
    subject: email.subject,
    text: email.text,
    html: email.html,
  });
  if (error) throw new Error(`The email failed: ${error.message}`);
  console.log('Sent the digest by email.');
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats.default(ajv);
ajv.addSchema(schema);
function specErrors(type: string, record: unknown) {
  const check = ajv.getSchema(`${schema.$id}#/$defs/${type}`)!;
  return check(record) ? null : ajv.errorsText(check.errors);
}

type SeedFile = { path: string; label: string; text: string };
type Targets = {
  /** Each organization's slug and slug aliases, by its slug. */
  names: Map<string, string[]>;
  /** Each organization's slug, by its slug or a slug alias. */
  slugOf: Map<string, string>;
  /** Each organization's research file, by the organization's slug. */
  orgFiles: Map<string, SeedFile>;
  /** Each commitment file, by the commitment's slug. */
  commitmentFiles: Map<string, SeedFile>;
  /** The model names that an incident can have. */
  models: Set<string>;
  /** The seed models of each organization, by its slug. */
  orgModels: Map<string, string[]>;
};

function seedFile(dir: string, name: string): SeedFile {
  const path = join(ROOT, 'data/seed', dir, name);
  return { path, label: `data/seed/${dir}/${name}`, text: readFileSync(path, 'utf8') };
}

/** The seed files that changes go into, read now. */
async function targets(): Promise<Targets> {
  const [orgs, dbModels] = await Promise.all([
    prisma.organization.findMany({ select: { slug: true, slugAliases: true } }),
    prisma.model.findMany({ select: { name: true } }),
  ]);
  const names = new Map(orgs.map((o) => [o.slug, [o.slug, ...o.slugAliases]]));
  const orgFiles = new Map<string, SeedFile>();
  for (const { slug } of seedFiles('orgs')) {
    const file = seedFile('orgs', `${slug}.json`);
    const org = researchOrganization([(JSON.parse(file.text) as { slug?: string }).slug ?? slug], orgs);
    if (org) orgFiles.set(org.slug, file);
  }
  const commitmentFiles = new Map<string, SeedFile>();
  for (const { slug } of seedFiles('commitments')) {
    const file = seedFile('commitments', `${slug}.json`);
    commitmentFiles.set((JSON.parse(file.text) as { slug?: string }).slug ?? slug, file);
  }
  const seed = JSON.parse(readFileSync(join(ROOT, 'data/seed/system_cards.json'), 'utf8')) as {
    models: { id: string; organizationId?: string }[];
  };
  const orgModels = new Map<string, string[]>();
  for (const m of seed.models) {
    const org = m.organizationId ? researchOrganization([m.organizationId], orgs) : undefined;
    if (org) orgModels.set(org.slug, [...(orgModels.get(org.slug) ?? []), m.id]);
  }
  const models = new Set([...seed.models.map((m) => m.id), ...dbModels.map((m) => m.name)]);
  const slugOf = new Map([...names].flatMap(([slug, all]) => all.map((s): [string, string] => [s, slug])));
  return { names, slugOf, orgFiles, commitmentFiles, models, orgModels };
}

/** The organization's slug for a slug or a slug alias (an item can have an alias, like `xai`). */
const orgSlug = (t: Targets, org: string) => t.slugOf.get(org.toLowerCase()) ?? org;

/** The change's seed file with the change in it, and the problems of the new file. */
function tryChange(c: Change, t: Targets, checked: Checked): { file?: SeedFile; text?: string; problems: string[] } {
  c = { ...c, org: orgSlug(t, c.org) };
  const file = c.type === 'commitment' ? t.commitmentFiles.get(c.commitment!) : t.orgFiles.get(c.org);
  if (!file)
    return {
      problems: [c.type === 'commitment' ? `No commitment ${c.commitment}.` : `No research file for ${c.org}.`],
    };
  let text: string;
  try {
    text = applyChange(file.text, c, t.names.get(c.org) ?? [c.org], checked);
  } catch (e) {
    return { file, problems: [errorText(e)] };
  }
  if (c.type !== 'commitment') {
    const problems = parseResearch(text, file.label, specErrors).problems;
    const models = c.type === 'incident' && Array.isArray(c.record.models) ? c.record.models : [];
    for (const m of models)
      if (typeof m === 'string' && !t.models.has(m)) problems.push(`The model ${m} is not in the seed models.`);
    return { file, text, problems };
  }
  const known = new Set([...t.names.values()].flat());
  const r = parseCommitment(text, file.label, specErrors, known);
  const others = [...t.commitmentFiles.values()]
    .filter((f) => f !== file)
    .flatMap((f) => parseCommitment(f.text, f.label, specErrors).parsed ?? []);
  return { file, text, problems: [...r.problems, ...(r.parsed ? crossProblems([r.parsed, ...others]) : [])] };
}

/** The change with the problems of its seed file now, and a warning for a quote that is not on
 * the page. */
function checked(c: Change, t: Targets, check: Checked, page?: string): Change {
  const { problems: _p, warnings: old, ...rest } = c;
  const { problems } = tryChange(rest, t, check);
  const quote = (c.record.quote as { text?: unknown } | undefined)?.text;
  const warnings =
    page === undefined
      ? (old ?? [])
      : typeof quote === 'string' && missingParts(quote, page).length
        ? ['The quote is not in the page text.']
        : [];
  return { ...rest, ...(problems.length && { problems }), ...(warnings.length && { warnings }) };
}

const today = () => new Date().toISOString().slice(0, 10);

/** `checkedAt` and `checkedBy` of a commitment change: today, and the model of the draft. */
async function checkOf(draft: Draft | null): Promise<Checked> {
  const id = draft?.model;
  const m = id
    ? await prisma.model.findFirst({
        where: { OR: [{ name: id }, { aliases: { has: id } }] },
        select: { displayName: true },
      })
    : null;
  return { checkedAt: today(), checkedBy: `${m?.displayName ?? id ?? 'Person'} (research watch)` };
}

type Item = Awaited<ReturnType<typeof prisma.watchItem.findMany>>[number];

async function pageOf(url: string | null): Promise<string> {
  if (!url) return '(No URL.)';
  try {
    return textOf(await get(url), url) ?? '(No text: a PDF, and no pdftotext.)';
  } catch (e) {
    return `(The page did not load: ${errorText(e)}.)`;
  }
}

type Source = { page: string; read: string[]; tried: string[]; other?: boolean };

/** The text of the item's page, or of its archive.org copy, or else of other pages on the story.
 * `read`: the URLs that the text is from (none: nothing could be read). `other`: not the item's own
 * page. An error of the search throws, so the item stays open for the next run. */
async function sourceOf(i: Item, own?: string): Promise<Source> {
  const page = own ?? (await pageOf(i.url));
  const tried = i.url ? [i.url] : [];
  if (!i.url || pageRead(page, Infinity)) return { page, read: pageRead(page, Infinity) ? tried : [], tried };
  try {
    const copy = archiveCopy(
      JSON.parse(
        (await get(`https://archive.org/wayback/available?url=${encodeURIComponent(i.url)}`)).bytes.toString(),
      ),
    );
    if (copy) {
      const text = await pageOf(copy);
      if (pageRead(text, Infinity)) {
        console.log(`  the page does not load: read ${copy}`);
        return { page: text, read: [i.url], tried };
      }
      tried.push(copy);
    }
  } catch (e) {
    console.log(`  archive.org: ${errorText(e)}`);
  }
  const models = triageModels(i.org ?? undefined, roleModels('source_finder'), lab);
  const reply = await searchWeb(models, sourceSearchPrompt({ ...i, url: i.url }));
  const found: { url: string; text: string }[] = [];
  for (const url of foundUrls(json(reply.text), i.url, normUrl)) {
    if (found.length >= OTHER_PAGES) break;
    const text = await pageOf(url);
    tried.push(url);
    if (pageRead(text, Infinity)) found.push({ url, text: text.slice(0, OTHER_TEXT) });
  }
  if (!found.length) return { page, read: [], tried };
  console.log(`  the page does not load: read ${found.map((f) => f.url).join(', ')}`);
  return {
    page: found.map((f) => `# ${f.url}\n\n${f.text}`).join('\n\n'),
    read: found.map((f) => f.url),
    tried,
    other: true,
  };
}

/** Why an item with no readable source is closed. */
const unreadNote = (s: Source) => `No source could be read. Tried: ${s.tried.join(', ') || '(no URL)'}.`;

/** The line above the page text of a prompt, when the text is not from the item's own page. */
const otherLine = (s: Source) =>
  s.other &&
  `The item's own page did not load. The text below is of other pages on the same story, each under its URL. Use only the pages that are on the item's story. Cite only these URLs as sources, and not the item's own URL. With no page on the story, give no changes.`;

async function incidentPrompt(i: Item, t: Targets) {
  const file = t.orgFiles.get(i.org!);
  const incidents = file ? ((JSON.parse(file.text) as { incidents?: SeedIncident[] }).incidents ?? []) : [];
  const tri = i.triage as Triage | null;
  const target = tri?.update ? incidents.find((x) => x.slug === tri.update) : undefined;
  const source = await sourceOf(i);
  const page = source.page;
  const text = [
    `Today: ${today()}. The watch found the item on ${i.createdAt.toISOString().slice(0, 10)}.`,
    `Organization: ${i.org}`,
    `Title: ${i.title}`,
    `URL: ${i.url ?? i.key}`,
    i.note && `Note: ${i.note}`,
    tri && triageLine(tri),
    `Incidents of the organization that we have (slug: title, date):\n${incidents.map((k) => `- ${k.slug}: ${k.title}, ${k.date}`).join('\n') || '(none)'}`,
    target && `The incident that the page can update, as the file has it:\n${JSON.stringify(target, null, 1)}`,
    `The organization's models (names for \`models\`):\n${(t.orgModels.get(i.org!) ?? []).join('\n') || '(none)'}`,
    otherLine(source),
    `Text of the page:\n${page.slice(0, DRAFT_TEXT)}`,
  ];
  const doc = readFileSync(join(ROOT, 'data/seed/org-research-prompt.md'), 'utf8');
  return { system: incidentDraftSystem(doc), text: text.filter(Boolean).join('\n\n'), source };
}

type SeedCommitment = {
  slug: string;
  name: string;
  summary?: string;
  criteria: { key: string; label: string; description?: string }[];
  orgs: {
    org: string;
    summary?: string;
    checkedAt?: string;
    events: { date: string; kind: string; title: string; state?: unknown }[];
  }[];
};

async function commitmentPrompt(i: Item, t: Targets) {
  const names = t.names.get(i.org!) ?? [i.org!];
  const stored = i.url ? await prisma.watchPage.findUnique({ where: { url: i.url } }) : null;
  const source = await sourceOf(i, stored?.text ?? undefined);
  const page = source.page;
  const commitments = [...t.commitmentFiles.values()].map((f) => {
    const c = JSON.parse(f.text) as SeedCommitment;
    const entry = c.orgs.find((o) => names.includes(o.org));
    const criteria = c.criteria.map((k) => `- ${k.key}: ${k.label}${k.description ? `. ${k.description}` : ''}`);
    const events = entry?.events.map((e) => `- ${e.date} ${e.kind}: ${e.title}`) ?? [];
    return [
      `## ${c.slug}: ${c.name}`,
      c.summary,
      `Criteria:\n${criteria.join('\n')}`,
      entry
        ? `The organization's entry (org "${entry.org}", checked ${entry.checkedAt}): ${entry.summary ?? '(no summary)'}\nEvents:\n${events.join('\n') || '(none)'}\nNewest state:\n${JSON.stringify(entry.events.at(-1)?.state ?? null)}`
        : 'The organization has no entry for this commitment.',
    ]
      .filter(Boolean)
      .join('\n');
  });
  const text = [
    `Today: ${today()}. The watch found the change on ${i.createdAt.toISOString().slice(0, 10)}.`,
    `Organization: ${i.org}`,
    `Page: ${i.title} (${i.url ?? i.key})`,
    `The change:\n${(i.note ?? '(none)').slice(0, CHANGE_TEXT)}`,
    otherLine(source),
    `New text of the page:\n${page.slice(0, DRAFT_TEXT)}`,
    `# The commitments\n\n${commitments.join('\n\n')}`,
  ];
  const doc = readFileSync(join(ROOT, 'data/seed/commitment-research-prompt.md'), 'utf8');
  return { system: commitmentDraftSystem(doc), text: text.filter(Boolean).join('\n\n'), source };
}

/** A draft by the `research_drafter` models. A reply with problems gets one more try. */
async function writeDraft(org: string, system: string, text: string, source: Source, t: Targets): Promise<Draft> {
  const page = source.page;
  const models = triageModels(org, roleModels('research_drafter'), lab);
  let prompt = text;
  for (let attempt = 1; ; attempt++) {
    const reply = await askModel(models, system, [{ type: 'text', text: prompt }], 32_000, true);
    let parsed: Pick<Draft, 'changes' | 'note'>;
    try {
      parsed = parseDraft(json(reply.text), org);
    } catch (e) {
      if (attempt >= 2) throw e;
      prompt = `${text}\n\nYour last reply was not valid (${errorText(e)}). Reply again.`;
      continue;
    }
    const draft: Draft = {
      ...parsed,
      model: reply.model,
      at: new Date().toISOString(),
      ...(!pageRead(page, DRAFT_TEXT) && { unread: true }),
    };
    const check = await checkOf(draft);
    draft.changes = draft.changes.map((c) => {
      const done = checked(c, t, check, page);
      const cited = source.other ? unreadCitations(done.record, source.read, normUrl) : [];
      const warnings = [...(done.warnings ?? []), ...cited.map((u) => `The drafter did not read this source: ${u}`)];
      return { ...done, ...(warnings.length && { warnings }) };
    });
    const problems = draft.changes.flatMap((c, n) => (c.problems ?? []).map((p) => `Change ${n}: ${p}`));
    if (!problems.length || attempt >= 2) return draft;
    prompt = `${text}\n\nYour last reply:\n${reply.text}\n\nIts problems:\n${problems.map((p) => `- ${p}`).join('\n')}\n\nReply again with each change, fixed.`;
  }
}

function changeLine(c: Change, n: number) {
  const r = c.record as { title?: string; date?: string };
  const where = c.type === 'event' ? ` of ${c.incident}` : c.type === 'commitment' ? ` (${c.commitment})` : '';
  const lines = [`  ${n}. ${c.type}${where} [${c.status}]: ${r.date ?? '?'} ${r.title ?? '(no title)'}`];
  for (const p of c.problems ?? []) lines.push(`     ! ${p}`);
  for (const w of c.warnings ?? []) lines.push(`     ? ${w}`);
  if (c.reason) lines.push(`     reason: ${c.reason}`);
  return lines.join('\n');
}

const asJson = (d: Draft) => d as unknown as Prisma.InputJsonValue;

async function draft() {
  const ref = argv[1] && !argv[1].startsWith('--') ? argv[1] : undefined;
  const all = argv.includes('--all');
  const items = ref
    ? await prisma.watchItem.findMany({ where: { id: ref } })
    : (
        await prisma.watchItem.findMany({
          where: { status: 'new', kind: { in: ['incident', 'commitment'] } },
          orderBy: { createdAt: 'asc' },
        })
      ).filter(
        (i) =>
          (all || !i.draft) &&
          (i.kind === 'commitment' || ['in', 'update'].includes((i.triage as Triage | null)?.decision ?? '')),
      );
  if (ref && !items.length) throw new Error(`No item with id ${ref}`);
  const t = await targets();
  console.log(`# Research watch drafts${apply ? '' : ' (dry run)'}: ${items.length} items`);
  for (const i of items) {
    console.log(`\n- [${i.org ?? '?'}] ${i.title}\n  ${i.url ?? i.key}`);
    const old = i.draft as Draft | null;
    if (i.kind === 'model' || !i.org) {
      console.log('  skipped: a draft needs an incident or commitment item with an organization');
      continue;
    }
    if (old?.changes.some((c) => c.status !== 'new')) {
      console.log('  skipped: a change of the draft has a decision');
      continue;
    }
    let d: Draft;
    try {
      const item = { ...i, org: orgSlug(t, i.org) };
      const p = item.kind === 'incident' ? await incidentPrompt(item, t) : await commitmentPrompt(item, t);
      d = p.source.read.length
        ? await writeDraft(item.org, p.system, p.text, p.source, t)
        : { changes: [], note: unreadNote(p.source), at: new Date().toISOString(), unread: true };
    } catch (e) {
      console.log(`  error: ${errorText(e)}`);
      continue;
    }
    console.log(`  ${d.changes.length} changes [${d.model ?? 'no draft'}]${d.note ? `: ${d.note}` : ''}`);
    d.changes.forEach((c, n) => console.log(changeLine(c, n)));
    const closed = i.status === 'new' ? emptyDraftStatus(d) : null;
    if (closed) console.log('  no changes: the item is skipped');
    if (apply) await prisma.watchItem.update({ where: { id: i.id }, data: { draft: asJson(d), ...closed } });
  }
  console.log(`\nusage: ${JSON.stringify(usage)}`);
}

/** The item of argv[1], its draft, and the place of --change (`undefined` with no --change). */
async function itemRef() {
  const id = argv[1];
  if (!id || id.startsWith('--')) throw new Error(`${command} needs <id>`);
  const item = await prisma.watchItem.findUnique({ where: { id } });
  if (!item) throw new Error(`No item with id ${id}`);
  const draft = (item.draft as Draft | null) ?? null;
  const at = opt('change');
  const n = at === undefined ? undefined : Number(at);
  if (n !== undefined && !(Number.isInteger(n) && draft && n >= 0 && n < draft.changes.length))
    throw new Error(`The item has no change ${at}`);
  if (n !== undefined && draft!.changes[n].status !== 'new') throw new Error(`Change ${n} has a decision already`);
  return { item, draft, n };
}

async function edit() {
  const { item, draft: old, n } = await itemRef();
  const path = opt('file');
  if (!path) throw new Error('edit needs --file <path or ->');
  if (!item.org) throw new Error('The item has no organization');
  const raw = JSON.parse(readFileSync(path === '-' ? 0 : path, 'utf8')) as unknown;
  const draft: Draft = old ?? { changes: [], at: new Date().toISOString() };
  const t = await targets();
  const c = checked(parseChange(raw, orgSlug(t, item.org)), t, await checkOf(draft));
  const changes = n === undefined ? [...draft.changes, c] : draft.changes.map((x, k) => (k === n ? c : x));
  console.log(`${apply ? 'Saved' : 'Would save'} change ${n ?? changes.length - 1} of ${item.title}:`);
  console.log(changeLine(c, n ?? changes.length - 1));
  if (apply) await prisma.watchItem.update({ where: { id: item.id }, data: { draft: asJson({ ...draft, changes }) } });
}

/** Imports the research and commitment seed files into this database, and prints the plan. */
function importSeed() {
  console.log('\nImport of the research and commitments into this database:');
  const keep = (s: string) =>
    s
      .split('\n')
      .filter((l) => !/postgres(ql)?:\/\/|npg_/.test(l))
      .filter((l) => /to create|to delete|problems|^\s+!/.test(l))
      .join('\n');
  try {
    const out = execFileSync('tsx', ['scripts/import-seed.ts', '--only', 'research,commitments', '--apply'], {
      cwd: join(ROOT, 'apps/web'),
      encoding: 'utf8',
      maxBuffer: 1 << 26,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    console.log(keep(out));
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    console.log(
      `${keep(err.stdout ?? '')}\nThe import failed: ${(err.stderr ?? errorText(e)).split('\n').slice(-5).join('\n')}`,
    );
    process.exitCode = 1;
  }
}

async function approve() {
  const { item, draft, n } = await itemRef();
  if (n === undefined) throw new Error('approve needs --change <n>');
  const c = draft!.changes[n];
  const r = tryChange(c, await targets(), await checkOf(draft));
  console.log(changeLine(c, n));
  if (r.problems.length) {
    console.log(`Cannot approve: the file would have problems:\n${r.problems.map((p) => `- ${p}`).join('\n')}`);
    if (apply) {
      const changes = draft!.changes.map((x, k) => (k === n ? { ...x, problems: r.problems } : x));
      await prisma.watchItem.update({ where: { id: item.id }, data: { draft: asJson({ ...draft!, changes }) } });
    }
    process.exitCode = 1;
    return;
  }
  console.log(`${apply ? 'Approved' : 'Would approve'}: it goes into ${r.file!.label}.`);
  if (!apply) return;
  writeFileSync(r.file!.path, r.text!);
  const { problems: _, ...rest } = c;
  const changes = draft!.changes.map((x, k) => (k === n ? { ...rest, status: 'approved' as const } : x));
  await prisma.watchItem.update({
    where: { id: item.id },
    data: { draft: asJson({ ...draft!, changes }), ...decidedStatus(changes) },
  });
  if (!argv.includes('--no-import')) importSeed();
}

async function reject() {
  const { item, draft, n } = await itemRef();
  const reason = opt('reason') || undefined;
  const changes = (draft?.changes ?? []).map((x, k) =>
    (n === undefined ? x.status === 'new' : k === n)
      ? { ...x, status: 'rejected' as const, ...(reason && { reason }) }
      : x,
  );
  const status = changes.length
    ? decidedStatus(changes)
    : { status: 'skipped' as const, reason: `Review: rejected. ${reason ?? ''}`.trim() };
  console.log(
    `${apply ? 'Rejected' : 'Would reject'} ${n === undefined ? 'each open change' : `change ${n}`} of ${item.title}${status ? `; the item is ${status.status}` : ''}.`,
  );
  if (apply)
    await prisma.watchItem.update({
      where: { id: item.id },
      data: { ...(draft && { draft: asJson({ ...draft, changes }) }), ...status },
    });
}

const COMMANDS: Record<string, () => Promise<void>> = {
  check,
  triage,
  list,
  add,
  set,
  rescope,
  digest,
  draft,
  edit,
  approve,
  reject,
};

(COMMANDS[command] ?? (() => Promise.reject(new Error(`Commands: ${Object.keys(COMMANDS).join(', ')}`))))()
  .catch((e) => {
    console.error(errorText(e));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
