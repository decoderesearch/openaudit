// The sources of the research watch (`scripts/watch.ts`), and the parts of it that need no network
// or database: links, page changes, new models and the triage prompt.
import { FRAMEWORKS } from '@/lib/frameworks';
import { createHash } from 'node:crypto';

export type WatchKind = 'incident' | 'commitment' | 'model';

/** A thing to add to the watch list. `key` is unique with `kind`. */
export type Candidate = {
  kind: WatchKind;
  key: string;
  org?: string;
  title: string;
  url?: string;
  note?: string;
  source: string;
};

/** Words of a post about an incident, misuse or a security event. */
const INCIDENT_WORDS =
  /misuse|malicious|threat|offensive|disrupt|incident|breach|investigat|espionage|sabotage|misalign|safeguard|vulnerab|exploit|attack|abuse|influence op|scam|fraud|leak|postmortem|unauthori[sz]ed/i;
/** Words of a post about AI, for security blogs that also write about other things. */
const AI_WORDS = /\bAI\b|\bLLMs?\b|agentic|\bagents?\b|gemini|copilot|chatgpt|claude|\bmodels?\b/i;

/** Pages where a lab lists its incident reports, threat reports or news. `link` matches the path
 * of a post. `filter`, when there, must match the post's link text or path. `org` is a slug or
 * slug alias. */
export const INCIDENT_INDEXES: { org: string; url: string; link: RegExp; filter?: RegExp[] }[] = [
  {
    org: 'openai',
    url: 'https://openai.com/safety-alignment/misalignment-reports/',
    link: /^\/safety-alignment\/misalignment-reports\/[a-z0-9-]+\/?$/,
  },
  {
    org: 'openai',
    url: 'https://openai.com/news/security/',
    link: /^\/index\/[a-z0-9-]+\/?$/,
    filter: [INCIDENT_WORDS],
  },
  {
    org: 'openai',
    url: 'https://openai.com/global-affairs/',
    link: /^\/index\/[a-z0-9-]+\/?$/,
    filter: [INCIDENT_WORDS],
  },
  { org: 'anthropic', url: 'https://www.anthropic.com/news', link: /^\/news\/[a-z0-9-]+$/, filter: [INCIDENT_WORDS] },
  {
    org: 'google',
    url: 'https://cloud.google.com/blog/topics/threat-intelligence',
    link: /^\/blog\/topics\/threat-intelligence\/[a-z0-9-]+\/?$/,
    filter: [INCIDENT_WORDS, AI_WORDS],
  },
  {
    org: 'microsoft',
    url: 'https://www.microsoft.com/en-us/security/blog/',
    link: /^\/en-us\/security\/blog\/20\d\d\/\d\d\/\d\d\/[a-z0-9-]+\/?$/,
    filter: [INCIDENT_WORDS, AI_WORDS],
  },
  { org: 'xai', url: 'https://spacexsi.com/news', link: /^\/news\/[a-z0-9-]+$/, filter: [INCIDENT_WORDS] },
];

/** Pages that moved: the old start of a `normUrl` URL, and the new one. */
const MOVED: [string, string][] = [
  ['alignment.openai.com/misalignment-reports/', 'openai.com/safety-alignment/misalignment-reports/'],
  ['x.ai/news/', 'spacexsi.com/news/'],
];

/** The words of a link for a filter: its text, and its last path part with spaces. */
export const linkWords = (l: { url: string; text: string }) =>
  `${l.text} ${new URL(l.url).pathname.split('/').filter(Boolean).at(-1)?.replace(/-/g, ' ') ?? ''}`;

/** Pages to fetch for commitment changes: each safety framework that the site links. `org` is a
 * slug or slug alias. */
export const WATCH_PAGES = Object.entries(FRAMEWORKS).map(([id, f]) => ({
  url: f.url,
  label: f.name,
  org: id.split('-')[0],
}));

/** A URL in one form for compares: no `www.`, fragment, tracking parameters or end slash. */
export function normUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return raw.trim();
  }
  for (const k of [...u.searchParams.keys()])
    if (/^(utm_|ref$|ref_src$|fbclid$|gclid$)/.test(k)) u.searchParams.delete(k);
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const path = u.pathname.replace(/\/+$/, '');
  const out = `${host}${path}${u.search}`;
  const move = MOVED.find(([from]) => out.startsWith(from));
  return move ? move[1] + out.slice(move[0].length) : out;
}

/** Each URL in the texts, as `normUrl` gives it. */
export function citedUrls(texts: string[]): Set<string> {
  const out = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(/https?:\/\/[^\s"'<>)\]\\]+/g)) out.add(normUrl(m[0]));
  return out;
}

const decode = (s: string) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();

/** The links of a page whose path `pattern` matches, once each, with their text (the text of
 * the link's heading, when it has one). */
export function indexLinks(html: string, base: string, pattern: RegExp): { url: string; text: string }[] {
  const out = new Map<string, string>();
  for (const [, href, inner] of html.matchAll(/<a\b[^>]*?href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const url = new URL(decode(href), base);
    if (url.origin !== new URL(base).origin || !pattern.test(url.pathname)) continue;
    const heading = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/.exec(inner)?.[1];
    const text = decode((heading ?? inner).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
    const key = url.href.replace(/\/+$/, '/');
    if (!out.get(key)) out.set(key, text);
  }
  return [...out].map(([url, text]) => ({ url, text }));
}

/** Text for a hash: one space between words, and no empty lines. */
export const pageHash = (text: string) =>
  createHash('sha256')
    .update(
      text
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n+/g, '\n')
        .trim(),
    )
    .digest('hex');

/** The lines that a change added and removed, in order, with at most `max` characters of each. */
export function textChange(before: string, after: string, max = 600): { added: string; removed: string } {
  const lines = (s: string) =>
    s
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
  const [a, b] = [lines(before), lines(after)];
  const [inA, inB] = [new Set(a), new Set(b)];
  const cut = (ls: string[]) => {
    const s = ls.join('\n');
    return s.length > max ? `${s.slice(0, max)} [...]` : s;
  };
  return { added: cut(b.filter((l) => !inA.has(l))), removed: cut(a.filter((l) => !inB.has(l))) };
}

/** A watch item in the digest. `triage` is a `Triage`, or null. */
export type DigestItem = {
  kind: string;
  org: string | null;
  title: string;
  url: string | null;
  key: string;
  note: string | null;
  triage: unknown;
};

const KIND_NAMES: Record<string, [string, string]> = {
  incident: ['incident', 'incidents'],
  commitment: ['commitment change', 'commitment changes'],
  model: ['model', 'models'],
};
const DECISION_ORDER = ['in', 'update', 'unsure'];

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The digest email of the new items: incidents in triage order (in, update, unsure, no triage),
 * then commitments with their changed lines, then models, then the pages that did not load. */
export function digestEmail(
  items: DigestItem[],
  failedPages: { label: string; url: string; error: string }[],
  open: number,
): { subject: string; text: string; html: string } {
  const counts = Object.entries(KIND_NAMES).flatMap(([kind, [one, many]]) => {
    const n = items.filter((i) => i.kind === kind).length;
    return n ? [`${n} ${n === 1 ? one : many}`] : [];
  });
  const rank = (i: DigestItem) => {
    const d = (i.triage as Triage | null)?.decision;
    return d && DECISION_ORDER.includes(d) ? DECISION_ORDER.indexOf(d) : DECISION_ORDER.length;
  };
  const parts: string[] = [];
  for (const [kind, [, many]] of Object.entries(KIND_NAMES)) {
    const of = items.filter((i) => i.kind === kind).sort((a, b) => rank(a) - rank(b));
    if (!of.length) continue;
    parts.push(`## New ${many} (${of.length})`);
    for (const i of of) {
      const t = i.triage as Triage | null;
      const lines = [`- [${i.org ?? '?'}] ${i.title}`, `  ${i.url ?? i.key}`];
      if (t)
        lines.push(
          `  Triage: ${t.decision}${t.update ? ` (${t.update})` : ''}${t.kind ? `, kind ${t.kind}` : ''}. ${t.reason}`,
        );
      if (kind === 'commitment' && i.note) lines.push(i.note.replace(/^/gm, '    '));
      parts.push(lines.join('\n'));
    }
  }
  if (failedPages.length)
    parts.push(
      ['## Pages that did not load', ...failedPages.map((p) => `- ${p.label}: ${p.url} (${p.error})`)].join('\n'),
    );
  if (!parts.length) parts.push('Nothing new.');
  parts.push(`Open items: ${open}. Review them on http://localhost:3300/admin/sync (pnpm dev in apps/web).`);
  const text = `${parts.join('\n\n')}\n`;
  const html = `<pre style="font-family:ui-monospace,Menlo,monospace;font-size:13px;white-space:pre-wrap">${escapeHtml(
    text,
  ).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`)}</pre>`;
  return { subject: `OpenAudit research watch: ${counts.join(', ') || 'nothing new'}`, text, html };
}

/** A model in the OpenRouter list (`/api/v1/models`). `created` is in seconds. */
export type RouterModel = {
  id: string;
  name?: string;
  created?: number;
  canonical_slug?: string;
  hugging_face_id?: string | null;
};

/** The OpenRouter models that we do not have, of an organization that we track, made on or after
 * `since`. Aliases (`~`), variants (`:free`, `:batch`) and OpenRouter's own routers do not count.
 * `known` has lower-case model names; `prefixOrg` gives the organization of an id prefix. */
export function newModels(
  models: RouterModel[],
  known: Set<string>,
  prefixOrg: Map<string, string>,
  since: Date,
): { candidates: Candidate[]; untracked: number } {
  const candidates: Candidate[] = [];
  let untracked = 0;
  for (const m of models) {
    const prefix = m.id.split('/')[0];
    if (m.id.startsWith('~') || m.id.includes(':') || prefix === 'openrouter') continue;
    if ((m.created ?? 0) * 1000 < since.getTime()) continue;
    const names = [m.id, m.canonical_slug, m.hugging_face_id].filter((n): n is string => !!n);
    if (names.some((n) => known.has(n.toLowerCase()))) continue;
    const org = prefixOrg.get(prefix);
    if (!org) {
      untracked++;
      continue;
    }
    const day = m.created ? new Date(m.created * 1000).toISOString().slice(0, 10) : undefined;
    candidates.push({
      kind: 'model',
      key: m.id,
      org,
      title: m.name ?? m.id,
      url: `https://openrouter.ai/${m.id}`,
      note: [day && `On OpenRouter since ${day}.`, m.hugging_face_id && `Hugging Face: ${m.hugging_face_id}.`]
        .filter(Boolean)
        .join(' '),
      source: 'openrouter',
    });
  }
  return { candidates, untracked };
}

/** The scope rules of the research prompt (`data/seed/org-research-prompt.md`): from "Incident
 * dates" to the rule before "Models". */
export function scopeRules(prompt: string): string {
  const start = prompt.indexOf('- **Incident dates.**');
  const end = prompt.indexOf('- **Models.**', start);
  if (start < 0 || end < 0) throw new Error('The research prompt has no "Incident dates" or "Models" rule');
  return prompt.slice(start, end).trim();
}

const ANSWER = `Answer with one JSON object and no other text:
{"decision": "in" | "out" | "unsure"${'{UPDATE}'}, "kind": 1 | 2 | 3 | 4 | 5 | null, "reason": "<one short sentence>"${'{SLUG}'}}
- \`kind\` is the kind of incident in the scope rules (1 to 5). It is null for "out".
- \`reason\` names the rule that decides. Use plain words, and no URLs.
Use only the text that you get. Do not add facts. When the text does not show enough to decide,
or the item is near a limit of the rules, the decision is "unsure".`;

/** The system prompt for a new watch item: a post or a story that can be an incident. */
export const triageSystem = (rules: string) =>
  `You sort items for the OpenAudit research watch. An item is a news story, a lab post or a report
that can be an AI safety incident of an organization. Decide with the scope rules below, which are
the rules for the research.
- "in": a new incident in scope, with the significance that the rules need.
- "update": a story that one of the organization's incidents (in the list) already tells. Give its
  slug in "update". A new fact about it is a timeline event, not a new incident.
- "out": the rules leave it out, or it is not about an incident.

${ANSWER.replace('{UPDATE}', ' | "update"').replace('{SLUG}', ', "update": "<slug>" | null')}

Scope rules:
${rules}`;

/** The system prompt for an incident that the research has now, after a change of the rules. */
export const rescopeSystem = (rules: string) =>
  `You check incidents for the OpenAudit research. Each one is an incident that the research has
now. The scope rules below changed. Decide if the incident is still in scope. \`Date\` is the date
of the first event. The research checked the facts of the summary and the description, and the
sources show who reported it (the list can be short).
- "in": it is in scope by the rules, with the significance that they need.
- "out": the rules leave it out.

${ANSWER.replace('{UPDATE}', '').replace('{SLUG}', '')}

Scope rules:
${rules}`;

export type Triage = {
  decision: 'in' | 'out' | 'unsure' | 'update';
  kind: number | null;
  reason: string;
  update?: string | null;
};

/** A triage reply, checked. `update` is allowed only for watch items. */
export function parseTriage(reply: unknown, allowUpdate: boolean): Triage {
  const r = reply as Partial<Triage>;
  const decisions = allowUpdate ? ['in', 'out', 'unsure', 'update'] : ['in', 'out', 'unsure'];
  if (!r || !decisions.includes(r.decision as string)) throw new Error(`bad decision: ${JSON.stringify(r?.decision)}`);
  if (r.kind !== null && r.kind !== undefined && ![1, 2, 3, 4, 5].includes(r.kind))
    throw new Error(`bad kind: ${r.kind}`);
  if (typeof r.reason !== 'string' || !r.reason.trim()) throw new Error('no reason');
  if (r.decision === 'update' && typeof r.update !== 'string') throw new Error('an update needs the slug');
  return {
    decision: r.decision as Triage['decision'],
    kind: r.decision === 'out' ? null : (r.kind ?? null),
    reason: r.reason.trim(),
    ...(allowUpdate ? { update: r.decision === 'update' ? r.update : null } : {}),
  };
}

/** The triage models for an organization: the ones of other labs first. */
export function triageModels(org: string | undefined, all: string[], lab: (model: string) => string): string[] {
  const own = org ? lab(`${org}/x`) : undefined;
  return [...all.filter((m) => lab(m) !== own), ...all.filter((m) => lab(m) === own)];
}
