import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
  scopeRules,
  textChange,
  triageModels,
} from './watch-sources';

describe('normUrl', () => {
  it('drops www, the fragment, tracking parameters and the end slash', () => {
    expect(normUrl('https://www.Example.com/a/b/?utm_source=x&id=3#top')).toBe('example.com/a/b?id=3');
    expect(normUrl('http://example.com/a')).toBe(normUrl('https://example.com/a/'));
  });
  it('gives the new URL of a page that moved', () => {
    expect(normUrl('https://alignment.openai.com/misalignment-reports/one/')).toBe(
      normUrl('https://openai.com/safety-alignment/misalignment-reports/one'),
    );
  });
});

describe('citedUrls', () => {
  it('finds URLs in JSON and Markdown', () => {
    const urls = citedUrls(['{"url":"https://a.com/x/"}', '[Reuters](https://www.reuters.com/y?utm_medium=z).']);
    expect([...urls]).toEqual(['a.com/x', 'reuters.com/y']);
  });
});

describe('indexLinks', () => {
  it('keeps same-site links that match, once each, with their text', () => {
    const html = `<a href="/misalignment-reports/one/"><h3>One</h3></a><a href="/misalignment-reports/one/">x</a>
      <a href="/misalignment-reports/">Index</a><a href="https://other.com/misalignment-reports/two/">Other</a>`;
    expect(
      indexLinks(html, 'https://alignment.openai.com/misalignment-reports/', /^\/misalignment-reports\/[a-z0-9-]+\/?$/),
    ).toEqual([{ url: 'https://alignment.openai.com/misalignment-reports/one/', text: 'One' }]);
  });
  it('uses the heading of a link for its text', () => {
    const html = '<a href="/p/a"><div>Tag</div><h5>Title</h5><p>By X</p></a>';
    expect(indexLinks(html, 'https://a.com/', /^\/p\//)).toEqual([{ url: 'https://a.com/p/a', text: 'Title' }]);
  });
});

describe('pageHash and textChange', () => {
  it('ignores spaces and empty lines', () => {
    expect(pageHash('a  b\n\n\nc')).toBe(pageHash('a b\nc '));
  });
  it('gives the added and removed lines', () => {
    expect(textChange('a\nb\nc', 'a\nc\nd')).toEqual({ added: 'd', removed: 'b' });
    expect(textChange('', 'x'.repeat(10), 4).added).toBe('xxxx [...]');
  });
});

describe('newModels', () => {
  const since = new Date('2026-11-01');
  const t = (day: string) => new Date(day).getTime() / 1000;
  it('lists new models of tracked organizations only', () => {
    const { candidates, untracked } = newModels(
      [
        { id: 'openai/gpt-6.2', name: 'GPT-6.2', created: t('2026-11-17') },
        { id: 'openai/gpt-6.2:batch', created: t('2026-11-17') },
        { id: '~google/gemini-latest', created: t('2026-11-30') },
        { id: 'openrouter/auto', created: t('2026-11-05') },
        { id: 'openai/gpt-4o', created: t('2026-11-20') },
        {
          id: 'qwen/qwen4',
          canonical_slug: 'qwen/qwen4-0101',
          hugging_face_id: 'Qwen/Qwen4',
          created: t('2026-11-16'),
        },
        { id: 'openai/old', created: t('2026-10-01') },
        { id: 'small-lab/model', created: t('2026-11-20') },
      ],
      new Set(['openai/gpt-4o', 'qwen/qwen4']),
      new Map([
        ['openai', 'openai'],
        ['qwen', 'alibaba'],
      ]),
      since,
    );
    expect(candidates.map((c) => [c.key, c.org, c.title])).toEqual([['openai/gpt-6.2', 'openai', 'GPT-6.2']]);
    expect(candidates[0].note).toBe('On OpenRouter since 2026-11-17.');
    expect(untracked).toBe(1);
  });
});

describe('linkWords and the index filters', () => {
  const words = (url: string, text = '') => linkWords({ url, text });
  const passes = (org: string, url: string, text = '') =>
    INCIDENT_INDEXES.filter((s) => s.url.includes(org)).some((s) =>
      (s.filter ?? []).every((f) => f.test(words(url, text))),
    );
  it('reads the last path part as words', () => {
    expect(words('https://openai.com/index/disrupting-malicious-uses/', 'News')).toBe('News disrupting malicious uses');
  });
  it('keeps incident posts and drops other news', () => {
    expect(passes('anthropic.com', 'https://www.anthropic.com/news/detecting-and-countering-misuse')).toBe(true);
    expect(passes('anthropic.com', 'https://www.anthropic.com/news/claude-6', 'Introducing Claude 6')).toBe(false);
  });
  it('needs AI words on security blogs', () => {
    const blog = 'https://www.microsoft.com/en-us/security/blog/2026/11/20/';
    expect(passes('microsoft.com', `${blog}ransomware-attack-on-banks/`)).toBe(false);
    expect(passes('microsoft.com', `${blog}threat-actors-misuse-ai-agents/`)).toBe(true);
  });
});

describe('scopeRules', () => {
  it('takes the scope rules of the research prompt', () => {
    const rules = scopeRules(
      readFileSync(new URL('../../../data/seed/org-research-prompt.md', import.meta.url), 'utf8'),
    );
    expect(rules.startsWith('- **Incident dates.**')).toBe(true);
    expect(rules).toContain('Significance');
    expect(rules).not.toContain('- **Models.**');
  });
});

describe('parseTriage', () => {
  it('checks the reply', () => {
    expect(parseTriage({ decision: 'out', kind: 2, reason: ' Not AI. ' }, true)).toEqual({
      decision: 'out',
      kind: null,
      reason: 'Not AI.',
      update: null,
    });
    expect(parseTriage({ decision: 'update', kind: 1, reason: 'Same.', update: 'x' }, true).update).toBe('x');
    expect(parseTriage({ decision: 'in', kind: 3, reason: 'Weights.' }, false)).toEqual({
      decision: 'in',
      kind: 3,
      reason: 'Weights.',
    });
    expect(() => parseTriage({ decision: 'update', kind: 1, reason: 'x', update: 'y' }, false)).toThrow();
    expect(() => parseTriage({ decision: 'in', kind: 6, reason: 'x' }, true)).toThrow();
    expect(() => parseTriage({ decision: 'in', kind: 1, reason: '' }, true)).toThrow();
  });
});

describe('triageModels', () => {
  const lab = (m: string) => m.split('/')[0];
  it('puts the models of the organization last', () => {
    expect(triageModels('openai', ['openai/a', 'anthropic/b'], lab)).toEqual(['anthropic/b', 'openai/a']);
    expect(triageModels(undefined, ['openai/a', 'anthropic/b'], lab)).toEqual(['openai/a', 'anthropic/b']);
  });
});

describe('digestEmail', () => {
  const item = (kind: string, title: string, decision?: string) => ({
    kind,
    org: 'openai',
    title,
    url: `https://a.com/${title}`,
    key: title,
    note: kind === 'commitment' ? 'Added:\nnew line' : null,
    triage: decision ? { decision, kind: 1, reason: 'Why.' } : null,
  });
  it('puts in and update first, and links URLs', () => {
    const e = digestEmail(
      [item('incident', 'u', 'unsure'), item('incident', 'i', 'in'), item('commitment', 'c'), item('model', 'm')],
      [{ label: 'Meta', url: 'https://m.com', error: 'HTTP 400' }],
      9,
    );
    expect(e.subject).toBe('OpenAudit research watch: 2 incidents, 1 commitment change, 1 model');
    expect(e.text.indexOf('] i\n')).toBeLessThan(e.text.indexOf('] u\n'));
    expect(e.text).toContain('  Triage: in, kind 1. Why.');
    expect(e.text).toContain('    Added:\n    new line');
    expect(e.text).toContain('- Meta: https://m.com (HTTP 400)');
    expect(e.html).toContain('<a href="https://a.com/i">https://a.com/i</a>');
  });
  it('says when nothing is new, and escapes HTML', () => {
    const e = digestEmail([], [], 0);
    expect(e.subject).toBe('OpenAudit research watch: nothing new');
    expect(e.text.startsWith('Nothing new.')).toBe(true);
    expect(digestEmail([item('model', '<b>')], [], 1).html).toContain('&lt;b&gt;');
  });
});
