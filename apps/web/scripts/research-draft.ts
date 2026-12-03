// Drafts of research changes from the research watch (scripts/watch.ts draft), and the edits that
// put an approved change into the text of a seed file. The rest of the file stays as it is.
import { jsonNodes, type JsonNode } from './json-text';

type Obj = Record<string, unknown>;

export const CHANGE_TYPES = ['incident', 'event', 'commitment'] as const;
export type ChangeStatus = 'new' | 'approved' | 'rejected';

/** One change: a new incident, a new timeline event of an incident, or a new commitment event. */
export type Change = {
  type: (typeof CHANGE_TYPES)[number];
  /** The organization's slug. */
  org: string;
  /** `event`: the incident's slug. */
  incident?: string;
  /** `commitment`: the commitment's slug. */
  commitment?: string;
  /** The record in the seed file's format, with no `order`. */
  record: Obj;
  /** `commitment`: the organization's new summary of the commitment. */
  summary?: string;
  status: ChangeStatus;
  reason?: string;
  /** Problems from the last check. A change with problems cannot be approved. */
  problems?: string[];
  /** Points for the reviewer to check, for example a quote that is not on the page. */
  warnings?: string[];
};

export type Draft = {
  changes: Change[];
  note?: string;
  model?: string;
  at?: string;
  /** No source of the item could be read in full, so no changes does not mean nothing new. */
  unread?: boolean;
};

/** The shortest text that counts as a page: less is an error or a bot check. */
const MIN_PAGE = 200;
/** True when `page` is the text of a page, not a "(The page did not load)" line, and a drafter that
 * reads `max` characters gets all of it. */
export const pageRead = (page: string, max: number) =>
  page.length <= max && page.trim().length >= MIN_PAGE && !/^\((No URL|No text|The page did not load)/.test(page);

/** The item's status after a draft with no changes: skipped, with the note as the reason. Null when
 * there is a change to review. An item that the watch could not read is also closed: a person
 * must not have to read it. */
export function emptyDraftStatus(d: Draft): { status: 'skipped'; reason: string } | null {
  if (d.changes.length) return null;
  return {
    status: 'skipped',
    reason: `Draft: ${d.unread ? 'could not read a full source' : 'no changes'}. ${d.note ?? ''}`.trim(),
  };
}

/** The prompt of the `source_finder` models. */
export const sourceSearchPrompt = (i: { title: string; url: string; note?: string | null; org?: string | null }) =>
  `The page below does not load. Search the web for other pages that tell of the same story: the
primary source (a report, a court document, a post of the organization) first, then news reports of
other outlets. Give only pages that you found in the search, that are on this story, and that can be
read with no account.

Title: ${i.title}
URL: ${i.url}
Organization: ${i.org ?? 'unknown'}
${i.note ? `Note: ${i.note.slice(0, 2000)}\n` : ''}
Reply with JSON only: {"urls": ["https://..."]}, best first, at most 6. With none, reply {"urls": []}.`;

/** The links of a `source_finder` reply that the watch can read: public https pages, each once, and
 * not `skip` (the page that did not load). */
export function foundUrls(reply: unknown, skip: string, norm: (url: string) => string): string[] {
  const urls = (reply as { urls?: unknown } | null)?.urls;
  if (!Array.isArray(urls)) throw new Error('the reply needs a urls array');
  const seen = new Set([norm(skip)]);
  return urls
    .filter((raw): raw is string => {
      if (typeof raw !== 'string' || !URL.canParse(raw)) return false;
      const u = new URL(raw);
      // A name with a letter after its last dot: not an IP address or a local name.
      if (u.protocol !== 'https:' || u.port || !/\.[a-z][a-z0-9-]*$/i.test(u.hostname)) return false;
      if (/\.(local|internal|localhost|lan|home|arpa)$/i.test(u.hostname)) return false;
      const key = norm(raw);
      return !seen.has(key) && !!seen.add(key);
    })
    .slice(0, 6);
}

/** The raw copy (with no archive toolbar) in a reply of archive.org/wayback/available. */
export function archiveCopy(reply: unknown): string | undefined {
  const c = (reply as { archived_snapshots?: { closest?: { available?: boolean; status?: string; url?: string } } })
    ?.archived_snapshots?.closest;
  if (!c?.available || c.status !== '200' || !c.url) return undefined;
  return c.url.replace(/^http:/, 'https:').replace(/(\/web\/\d+)\//, '$1id_/');
}

/** The URLs that a change cites (sources and quote) and that are not in `read`. */
export function unreadCitations(record: Obj, read: string[], norm: (url: string) => string): string[] {
  const ok = new Set(read.map(norm));
  const cited: string[] = [];
  const walk = (v: unknown, key = ''): void => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => walk(x, k));
    else if (typeof v === 'string' && /^https?:/.test(v) && (key === 'url' || key === 'sources')) cited.push(v);
  };
  walk(record);
  return [...new Set(cited)].filter((u) => !ok.has(norm(u)));
}

/** Keys that the import sets. A record from a model must not have them. */
const SET_BY_IMPORT = ['id', 'order', 'organizationId', 'incidentId', 'orgCommitmentId'];

/** One change from a model reply or an edit, checked for shape. `org` is the item's organization. */
export function parseChange(raw: unknown, org?: string): Change {
  const c = raw as Partial<Change> | null;
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('a change must be an object');
  if (!CHANGE_TYPES.includes(c.type as Change['type'])) throw new Error(`bad change type: ${JSON.stringify(c.type)}`);
  const slug = c.org ?? org;
  if (typeof slug !== 'string' || !slug) throw new Error('a change needs org');
  if (!c.record || typeof c.record !== 'object' || Array.isArray(c.record))
    throw new Error('a change needs a record object');
  if (c.type === 'event' && (typeof c.incident !== 'string' || !c.incident))
    throw new Error('an event needs incident (the slug of the incident)');
  if (c.type === 'commitment' && (typeof c.commitment !== 'string' || !c.commitment))
    throw new Error('a commitment event needs commitment (the slug of the commitment)');
  const record = Object.fromEntries(Object.entries(c.record).filter(([k]) => !SET_BY_IMPORT.includes(k)));
  return {
    type: c.type!,
    org: slug,
    ...(c.type === 'event' && { incident: c.incident }),
    ...(c.type === 'commitment' && { commitment: c.commitment }),
    record,
    ...(c.type === 'commitment' && typeof c.summary === 'string' && c.summary && { summary: c.summary }),
    status: 'new',
  };
}

/** A model reply: `{ "changes": [...], "note": "..." }`. No changes is a valid reply. */
export function parseDraft(reply: unknown, org?: string): Pick<Draft, 'changes' | 'note'> {
  const r = reply as { changes?: unknown; note?: unknown } | null;
  if (!r || !Array.isArray(r.changes)) throw new Error('the reply needs a changes array');
  return {
    changes: r.changes.map((c) => parseChange(c, org)),
    ...(typeof r.note === 'string' && r.note && { note: r.note }),
  };
}

/** The item's status when each change has a decision: done when one is approved. */
export function decidedStatus(changes: Change[]): { status: 'done' | 'skipped'; reason: string } | null {
  if (!changes.length || changes.some((c) => c.status === 'new')) return null;
  const approved = changes.filter((c) => c.status === 'approved').length;
  return approved
    ? { status: 'done', reason: `Review: ${approved} of ${changes.length} changes approved.` }
    : { status: 'skipped', reason: `Review: rejected. ${changes.map((c) => c.reason).find(Boolean) ?? ''}`.trim() };
}

const WIDTH = 160;
const isPlain = (v: unknown) => v === null || typeof v !== 'object';

/** JSON in the style of the seed files: a list or object of plain values is on one line when
 * it fits. `indent` is the indent of the line that the value starts on. */
export function formatJson(value: unknown, indent = ''): string {
  if (isPlain(value)) return JSON.stringify(value);
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    const line = `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
    if (value.every(isPlain) && indent.length + line.length <= WIDTH) return line;
    return `[\n${value.map((v) => inner + formatJson(v, inner)).join(',\n')}\n${indent}]`;
  }
  const entries = Object.entries(value as Obj).filter(([, v]) => v !== undefined);
  if (!entries.length) return '{}';
  const line = `{ ${entries.map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(', ')} }`;
  if (entries.every(([, v]) => isPlain(v)) && indent.length + line.length <= WIDTH) return line;
  return `{\n${entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${formatJson(v, inner)}`).join(',\n')}\n${indent}}`;
}

const indentAt = (text: string, pos: number) => {
  const start = text.lastIndexOf('\n', pos - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start, pos))![0];
};
const member = (node: JsonNode, key: string) => node.members?.find((m) => m.key === key)?.value;
const valueOf = (text: string, node: JsonNode | undefined) =>
  node ? (JSON.parse(text.slice(node.start, node.end)) as unknown) : undefined;

/** Puts `value` into the list `node` at `index`. */
function insertItem(text: string, node: JsonNode, index: number, value: unknown): string {
  const items = node.items!;
  if (!items.length) {
    const outer = indentAt(text, node.start);
    const inner = `${outer}  `;
    return `${text.slice(0, node.start)}[\n${inner}${formatJson(value, inner)}\n${outer}]${text.slice(node.end)}`;
  }
  const indent = indentAt(text, items[0].start);
  const formatted = formatJson(value, indent);
  if (index >= items.length) {
    const end = items.at(-1)!.end;
    return `${text.slice(0, end)},\n${indent}${formatted}${text.slice(end)}`;
  }
  const start = items[index].start;
  return `${text.slice(0, start)}${formatted},\n${indent}${text.slice(start)}`;
}

/** Sets a field of the object `node`. A new field goes before `before`, or after the last field. */
function setMember(text: string, node: JsonNode, key: string, value: unknown, before?: string): string {
  const members = node.members!;
  const indent = members.length ? indentAt(text, members[0].keyStart) : `${indentAt(text, node.start)}  `;
  const old = members.find((m) => m.key === key);
  if (old) return text.slice(0, old.value.start) + formatJson(value, indent) + text.slice(old.value.end);
  const field = `${JSON.stringify(key)}: ${formatJson(value, indent)}`;
  const next = members.find((m) => m.key === before);
  if (next) return `${text.slice(0, next.keyStart)}${field},\n${indent}${text.slice(next.keyStart)}`;
  if (!members.length)
    return `${text.slice(0, node.start)}{\n${indent}${field}\n${indentAt(text, node.start)}}${text.slice(node.end)}`;
  const end = members.at(-1)!.value.end;
  return `${text.slice(0, end)},\n${indent}${field}${text.slice(end)}`;
}

/** The place for a dated item in a list that is oldest first: after the items of the same date. */
function datedPlace(text: string, list: JsonNode, date: unknown): number {
  const dates = list.items!.map((n) => String((valueOf(text, n) as Obj | undefined)?.date ?? ''));
  let i = dates.length;
  while (i > 0 && dates[i - 1] > String(date ?? '')) i--;
  return i;
}

/** Adds an incident at the end of an organization file's `incidents`. */
export function addIncident(text: string, record: Obj): string {
  const list = member(jsonNodes(text), 'incidents');
  if (!list?.items) throw new Error('the file has no incidents list');
  return insertItem(text, list, list.items.length, record);
}

/** Adds a timeline event to an incident of an organization file, in date order. */
export function addIncidentEvent(text: string, slug: string, event: Obj): string {
  const incident = member(jsonNodes(text), 'incidents')?.items?.find((n) => valueOf(text, member(n, 'slug')) === slug);
  if (!incident) throw new Error(`the file has no incident ${slug}`);
  const timeline = member(incident, 'timeline');
  if (!timeline?.items) return setMember(text, incident, 'timeline', [event], 'sources');
  return insertItem(text, timeline, datedPlace(text, timeline, event.date), event);
}

export type Checked = { checkedAt: string; checkedBy: string };

/** Adds an event to an organization's entry in a commitment file, in date order, and sets its
 * check date and summary. `names` are the organization's slug and slug aliases. With no entry for
 * the organization, a new entry goes at the end. */
export function addCommitmentEvent(
  text: string,
  names: string[],
  event: Obj,
  checked: Checked,
  summary?: string,
): string {
  const entryOf = (t: string) =>
    member(jsonNodes(t), 'orgs')?.items?.find((n) => names.includes(String(valueOf(t, member(n, 'org')))));
  const orgs = member(jsonNodes(text), 'orgs');
  if (!orgs?.items) throw new Error('the file has no orgs list');
  const entry = entryOf(text);
  if (!entry) {
    const fresh = { org: names[0], ...checked, ...(summary && { summary }), events: [event] };
    return insertItem(text, orgs, orgs.items.length, fresh);
  }
  const events = member(entry, 'events');
  let out = events?.items
    ? insertItem(text, events, datedPlace(text, events, event.date), event)
    : setMember(text, entry, 'events', [event]);
  out = setMember(out, entryOf(out)!, 'checkedAt', checked.checkedAt);
  out = setMember(out, entryOf(out)!, 'checkedBy', checked.checkedBy);
  if (summary) out = setMember(out, entryOf(out)!, 'summary', summary, 'events');
  return out;
}

const REPLY = `Reply with JSON only, no other text:
{"changes": [ ... ], "note": "1 or 2 sentences for the reviewer: what you found, and what you are not sure of."}
No changes is a valid reply. Then tell why in "note".`;

/** The system prompt of an incident item's draft: the research prompt, then the task. */
export function incidentDraftSystem(researchPrompt: string): string {
  return `${researchPrompt}

# Your task now

Do not research a full organization now. Draft changes for one item of OpenAudit's research
watch: a page that can tell of a new incident, or of new events of an incident that we have. A
person reviews each change before it goes into the files. Use the rules and the format above.

- Use only the facts on the page and in the item. Do not add facts from memory. The page is the
  first source.
- A new incident: {"type": "incident", "record": {...}}. The record is one object of the file's
  \`incidents\` list, with each field, its \`timeline\` and its \`sources\`. Its \`slug\` must not be one
  of the organization's incident slugs. \`models\`: only names from the organization's model list,
  or [].
- New events of an incident that we have: {"type": "event", "incident": "<slug>", "record": {...}}
  for each event. The record is one object of the incident's \`timeline\`. Do not repeat an event
  that the incident has.
- Give no changes when the page is out of scope, or adds nothing to an incident that we have.
- Give at most one new incident.

${REPLY}`;
}

/** The system prompt of a commitment item's draft: the research prompt, then the task. */
export function commitmentDraftSystem(researchPrompt: string): string {
  return `${researchPrompt}

# Your task now

Do not research all organizations now. Draft changes for one item of OpenAudit's research watch:
a change on a page of one organization, for example its safety framework. You get the text that
was added and removed, the new text of the page, and each commitment with its criteria and the
organization's events and newest state. A person reviews each change before it goes into the
files.

- For each commitment that the change affects, give one event:
  {"type": "commitment", "commitment": "<slug>", "record": {...}, "summary": "..."}. The record is
  one object of the organization's \`events\`. Its \`state\` is the full state after the event, with
  a note for each criterion: start from the newest state, and change only what the page shows.
  \`summary\` is the organization's new summary for that commitment.
- The quote must be exact words from the page text. The page is the first source.
- \`date\`: the date that the page gives for the change, or else the date that the watch found it.
- A change of wording, layout, links or dates that does not change a commitment is not an event.
  Then give no changes.
- Use only the facts in the page text. Do not add facts from memory.

${REPLY}`;
}

// The key order of the seed formats. A database JSON column does not keep the order.
const KEYS = {
  incident: [
    'slug',
    'title',
    'date',
    'datePrecision',
    'endDate',
    'severity',
    'status',
    'primaryCategory',
    'categories',
    'models',
    'summary',
    'description',
    'timeline',
    'sources',
  ],
  event: ['date', 'datePrecision', 'title', 'description', 'sources'],
  orgSource: ['title', 'url', 'publisher', 'date'],
  commitmentEvent: ['date', 'datePrecision', 'kind', 'title', 'summary', 'quote', 'agreement', 'sources', 'state'],
  commitmentSource: ['url', 'title', 'publisher', 'date'],
  quote: ['text', 'url'],
  state: ['level', 'strength', 'duration', 'endDate', 'condition', 'criteria', 'verified', 'notes', 'limits'],
  note: ['commitment', 'missing'],
};

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
/** The object with `keys` first, in that order, then its other keys. */
const ordered = (o: Obj, keys: string[], fix: Record<string, (v: unknown) => unknown> = {}): Obj =>
  Object.fromEntries(
    [...keys.filter((k) => k in o), ...Object.keys(o).filter((k) => !keys.includes(k))].map((k) => [
      k,
      fix[k] ? fix[k](o[k]) : o[k],
    ]),
  );
const each = (f: (o: Obj) => Obj) => (v: unknown) => (Array.isArray(v) ? v.map((x) => (isObj(x) ? f(x) : x)) : v);
const orgSources = each((s) => ordered(s, KEYS.orgSource));
const incidentEvent = (e: Obj) => ordered(e, KEYS.event, { sources: orgSources });
const commitmentEvent = (e: Obj) =>
  ordered(e, KEYS.commitmentEvent, {
    quote: (q) => (isObj(q) ? ordered(q, KEYS.quote) : q),
    sources: each((s) => ordered(s, KEYS.commitmentSource)),
    state: (s) =>
      isObj(s)
        ? ordered(s, KEYS.state, {
            notes: (n) =>
              isObj(n)
                ? Object.fromEntries(Object.entries(n).map(([k, v]) => [k, isObj(v) ? ordered(v, KEYS.note) : v]))
                : n,
          })
        : s,
  });

/** The change's record with its keys in the order of the seed format. */
export function orderedRecord(c: Pick<Change, 'type' | 'record'>): Obj {
  if (c.type === 'incident')
    return ordered(c.record, KEYS.incident, { timeline: each(incidentEvent), sources: orgSources });
  return c.type === 'event' ? incidentEvent(c.record) : commitmentEvent(c.record);
}

/** The seed file text with the change in it. `names`: the organization's slug and slug aliases. */
export function applyChange(text: string, c: Change, names: string[], checked: Checked): string {
  const record = orderedRecord(c);
  if (c.type === 'incident') return addIncident(text, record);
  if (c.type === 'event') return addIncidentEvent(text, c.incident!, record);
  return addCommitmentEvent(text, names, record, checked, c.summary);
}
