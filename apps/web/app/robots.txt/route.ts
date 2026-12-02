import { NEXT_PUBLIC_URL } from '@/lib/env';
import { CANARY, NO_TRAINING } from '@/lib/legal';

// AI training crawlers may not read the site. Search crawlers and AI agents may, but not eval
// samples or runs: these pages are noindex. Content-Signal is Cloudflare's format for the same rule.
// Cloudflare's managed robots.txt is off: it adds a second `User-agent: *` group. When it blocks a
// new crawler, add it here.
const TRAINING_CRAWLERS = [
  'GPTBot',
  'ClaudeBot',
  'Claude-Web',
  'anthropic-ai',
  'CCBot',
  'Google-Extended',
  'GoogleOther',
  'Google-CloudVertexBot',
  'Applebot-Extended',
  'Bytespider',
  'Meta-ExternalAgent',
  'FacebookBot',
  'cohere-ai',
  'cohere-training-data-crawler',
  'MistralAI-Training',
  'KimiBot',
  'Diffbot',
  'Amazonbot',
  'AI2Bot',
  'PanguBot',
  'Timpibot',
  'omgili',
  'Cotoyogi',
  'ICC-Crawler',
];

// Other bots in Cloudflare's managed list: Baidu and Huawei search, and data and monitor bots.
const OTHER_BLOCKED = [
  'Baiduspider',
  'PetalBot',
  'AwarioSmartBot',
  'AwarioRssBot',
  'QualifiedBot',
  'atlassian-bot',
  'FishBot',
  'BorderxBot',
  'NavuBot',
  'SemrushBot-SWA',
  'WARDBot',
  'magpie-crawler',
  'CitibotSiteCrawler',
];

const PRIVATE = ['/evaluations/*/samples', '/runs/', '/samples/', '/api/', '/settings', '/onboarding'];

export function GET() {
  const body = [
    `# ${NO_TRAINING} See ${NEXT_PUBLIC_URL}/terms#ai-training`,
    `# ${CANARY}`,
    '#',
    '# As a condition of access to this site, you agree to obey the content signals below.',
    '# search: a search index and its results. ai-input: input to AI models for answers (such as',
    '# retrieval-augmented generation). ai-train: training or fine-tuning AI models.',
    '# These signals are an express reservation of rights under Article 4 of EU Directive 2019/790',
    '# on copyright and related rights in the Digital Single Market.',
    '',
    ...[...TRAINING_CRAWLERS, ...OTHER_BLOCKED].map((agent) => `User-agent: ${agent}`),
    'Disallow: /',
    '',
    'User-agent: *',
    'Content-Signal: search=yes, ai-input=yes, ai-train=no',
    ...PRIVATE.map((path) => `Disallow: ${path}`),
    '',
    `Sitemap: ${NEXT_PUBLIC_URL}/sitemap.xml`,
    `Host: ${NEXT_PUBLIC_URL}`,
    '',
  ].join('\n');
  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
}
