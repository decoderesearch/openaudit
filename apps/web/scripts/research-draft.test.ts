import { describe, expect, it } from 'vitest';
import {
  addCommitmentEvent,
  addIncident,
  addIncidentEvent,
  archiveCopy,
  decidedStatus,
  emptyDraftStatus,
  formatJson,
  foundUrls,
  orderedRecord,
  pageRead,
  parseDraft,
  unreadCitations,
  type Change,
} from './research-draft';

const ORG = `{
  "slug": "acme",
  "incidents": [
    {
      "slug": "a",
      "date": "2024-01",
      "categories": ["security"],
      "timeline": [
        { "date": "2024-01-02", "title": "One" },
        { "date": "2024-03-01", "title": "Three" }
      ],
      "sources": []
    },
    {
      "slug": "b",
      "date": "2025",
      "sources": []
    }
  ],
  "departures": []
}
`;

const COMMITMENT = `{
  "slug": "c",
  "orgs": [
    {
      "org": "acme",
      "checkedAt": "2026-01-01",
      "checkedBy": "Old",
      "events": [
        { "date": "2025-01-01", "title": "First" }
      ]
    }
  ]
}
`;

describe('other sources of an item', () => {
  const norm = (u: string) => u.replace(/\/$/, '');

  it('keeps public https links, each once, and not the page that did not load', () => {
    const urls = [
      'https://a.com/x',
      'https://a.com/x/',
      'https://b.com/story',
      'http://c.com/plain',
      'https://127.0.0.1/admin',
      'https://localhost/admin',
      'https://db.internal/x',
      'https://d.com:3300/x',
      'not a url',
      7,
    ];
    expect(foundUrls({ urls }, 'https://b.com/story', norm)).toEqual(['https://a.com/x']);
    expect(() => foundUrls({}, 'https://b.com/story', norm)).toThrow('urls array');
  });

  it('takes the raw archive copy of a page', () => {
    const closest = {
      available: true,
      status: '200',
      url: 'http://web.archive.org/web/20261202081932/https://a.com/x',
    };
    expect(archiveCopy({ archived_snapshots: { closest } })).toBe(
      'https://web.archive.org/web/20261202081932id_/https://a.com/x',
    );
    expect(archiveCopy({ archived_snapshots: {} })).toBeUndefined();
    expect(archiveCopy({ archived_snapshots: { closest: { ...closest, status: '403' } } })).toBeUndefined();
  });

  it('finds the citations that were not read', () => {
    const record = {
      sources: ['https://a.com/x', { url: 'https://b.com/y', title: 'https://not-a-source.com' }],
      timeline: [{ sources: [{ url: 'https://c.com/z' }] }],
    };
    expect(unreadCitations(record, ['https://a.com/x/', 'https://b.com/y'], norm)).toEqual(['https://c.com/z']);
  });
});

describe('a draft with no changes', () => {
  it('closes the item with the note', () => {
    expect(emptyDraftStatus({ changes: [], note: 'Only layout.' })).toEqual({
      status: 'skipped',
      reason: 'Draft: no changes. Only layout.',
    });
    expect(emptyDraftStatus({ changes: [], unread: true, note: 'Tried: x.' })).toEqual({
      status: 'skipped',
      reason: 'Draft: could not read a full source. Tried: x.',
    });
    const change: Change = { type: 'incident', org: 'acme', record: {}, status: 'new' };
    expect(emptyDraftStatus({ changes: [change] })).toBeNull();
  });
  it('knows a page from an error', () => {
    expect(pageRead('word '.repeat(100), 1000)).toBe(true);
    expect(pageRead('word '.repeat(100), 400)).toBe(false);
    expect(pageRead(`(The page did not load: ${'x'.repeat(300)}.)`, 1000)).toBe(false);
    expect(pageRead('Just a moment...', 1000)).toBe(false);
  });
});

describe('formatJson', () => {
  it('puts short lists and plain objects on one line', () => {
    expect(formatJson({ a: ['x', 'y'], b: { url: 'u', title: 't' } })).toBe(
      '{\n  "a": ["x", "y"],\n  "b": { "url": "u", "title": "t" }\n}',
    );
  });
});

describe('seed edits', () => {
  it('adds an incident at the end and keeps the other text', () => {
    const out = addIncident(ORG, { slug: 'c', date: '2026-05-01', sources: [] });
    expect(JSON.parse(out).incidents.map((i: { slug: string }) => i.slug)).toEqual(['a', 'b', 'c']);
    expect(out.startsWith(ORG.slice(0, ORG.indexOf('"departures"') - 8))).toBe(true);
    expect(out).toContain('    },\n    {\n      "slug": "c",');
  });

  it('adds a timeline event in date order', () => {
    const out = addIncidentEvent(ORG, 'a', { date: '2024-02-01', title: 'Two' });
    expect(JSON.parse(out).incidents[0].timeline.map((e: { title: string }) => e.title)).toEqual([
      'One',
      'Two',
      'Three',
    ]);
  });

  it('adds a timeline to an incident with none, before its sources', () => {
    const out = addIncidentEvent(ORG, 'b', { date: '2025-06', title: 'New' });
    const b = JSON.parse(out).incidents[1];
    expect(Object.keys(b)).toEqual(['slug', 'date', 'timeline', 'sources']);
    expect(b.timeline[0].title).toBe('New');
  });

  it('throws for an incident that the file does not have', () => {
    expect(() => addIncidentEvent(ORG, 'zzz', { date: '2025' })).toThrow('no incident zzz');
  });

  it('adds a commitment event and sets the check and summary', () => {
    const checked = { checkedAt: '2026-12-01', checkedBy: 'Model' };
    const out = JSON.parse(
      addCommitmentEvent(COMMITMENT, ['acme'], { date: '2026-11-30', title: 'Second' }, checked, 'S.'),
    );
    expect(out.orgs[0]).toEqual({
      org: 'acme',
      checkedAt: '2026-12-01',
      checkedBy: 'Model',
      summary: 'S.',
      events: [
        { date: '2025-01-01', title: 'First' },
        { date: '2026-11-30', title: 'Second' },
      ],
    });
  });

  it('adds an entry for an organization that the file does not have', () => {
    const checked = { checkedAt: '2026-12-01', checkedBy: 'Model' };
    const out = JSON.parse(addCommitmentEvent(COMMITMENT, ['new-org', 'alias'], { date: '2026', title: 'X' }, checked));
    expect(out.orgs[1]).toEqual({ org: 'new-org', ...checked, events: [{ date: '2026', title: 'X' }] });
  });
});

describe('orderedRecord', () => {
  it('puts the keys in the order of the seed format, also in nested records', () => {
    const r = orderedRecord({
      type: 'incident',
      record: {
        sources: [{ date: 'd', url: 'u', title: 't' }],
        timeline: [{ title: 'T', date: '2025' }],
        title: 'X',
        extra: 1,
        slug: 's',
      },
    });
    expect(Object.keys(r)).toEqual(['slug', 'title', 'timeline', 'sources', 'extra']);
    expect(Object.keys((r.sources as object[])[0])).toEqual(['title', 'url', 'date']);
    expect(Object.keys((r.timeline as object[])[0])).toEqual(['date', 'title']);
  });

  it('orders a commitment event, its sources and its state', () => {
    const r = orderedRecord({
      type: 'commitment',
      record: {
        state: { limits: [], notes: { a: { missing: 'm', commitment: 'c' } }, level: 'partial' },
        sources: [{ title: 't', url: 'u' }],
        title: 'T',
        date: '2026',
      },
    });
    expect(Object.keys(r)).toEqual(['date', 'title', 'sources', 'state']);
    expect(Object.keys((r.sources as object[])[0])).toEqual(['url', 'title']);
    const state = r.state as { notes: { a: object } };
    expect(Object.keys(state)).toEqual(['level', 'notes', 'limits']);
    expect(Object.keys(state.notes.a)).toEqual(['commitment', 'missing']);
  });
});

describe('parseDraft', () => {
  it('checks the changes and removes the keys that the import sets', () => {
    const d = parseDraft(
      { changes: [{ type: 'event', incident: 'a', record: { order: 3, date: '2025', title: 'T' } }], note: 'n' },
      'acme',
    );
    expect(d).toEqual({
      changes: [{ type: 'event', org: 'acme', incident: 'a', record: { date: '2025', title: 'T' }, status: 'new' }],
      note: 'n',
    });
  });

  it('refuses a change with no target', () => {
    expect(() => parseDraft({ changes: [{ type: 'commitment', record: {} }] }, 'acme')).toThrow('needs commitment');
    expect(() => parseDraft({ changes: [{ type: 'other', record: {} }] }, 'acme')).toThrow('bad change type');
  });
});

describe('decidedStatus', () => {
  const c = (status: Change['status'], reason?: string): Change => ({
    type: 'incident',
    org: 'acme',
    record: {},
    status,
    reason,
  });
  it('waits until each change has a decision', () => {
    expect(decidedStatus([c('approved'), c('new')])).toBeNull();
    expect(decidedStatus([])).toBeNull();
  });
  it('is done with one approval, and skipped when all are rejected', () => {
    expect(decidedStatus([c('approved'), c('rejected')])?.status).toBe('done');
    expect(decidedStatus([c('rejected', 'Not in scope.')])).toEqual({
      status: 'skipped',
      reason: 'Review: rejected. Not in scope.',
    });
  });
});
