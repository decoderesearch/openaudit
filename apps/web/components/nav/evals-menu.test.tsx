import type { NavMethods } from '@/lib/server/nav-methods';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EvalsMenu } from './evals-menu';

vi.mock('@/components/link', () => ({
  default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));

const method = { label: 'Probes', href: '/methods/probes', group: 'white_box', summary: 'Reads activations.' };
const leader = (label: string, score: string) => ({ label, href: `/methods/probes/${label}`, score, bar: null });

/** Opens the menu with `methods` as the method evals' data, and one model eval. */
async function open(methods: unknown) {
  const models = { evals: [modelEval], evalCount: 1, evalTotal: 1 };
  vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, json: () => Promise.resolve({ models, methods }) }));
  render(<EvalsMenu active={false} />);
  fireEvent.keyDown(screen.getByRole('link', { name: /Evaluations/ }), { key: 'ArrowDown' });
  await screen.findByText('Model Evaluations');
}

const modelEval = {
  label: 'AgentHarm',
  slug: 'agentharm',
  href: '/evaluations/agentharm',
  creator: 'Gray Swan',
  topic: 'Agentic Misuse',
  models: 30,
  worst: [{ label: 'Model W', href: '/a/w', score: '0.9', bar: null }],
  best: [{ label: 'Model B', href: '/a/b', score: '0.1', bar: null }],
};

afterEach(() => vi.unstubAllGlobals());
describe('EvalsMenu', () => {
  it('shows the model evals and the method evals, each in its own column', async () => {
    await open({ evals: [] });
    expect(screen.getByRole('region', { name: 'Model Evaluations' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Method Evaluations' })).toBeTruthy();
    expect(screen.getByText('AgentHarm')).toBeTruthy();
  });

  it('shows each method eval with what it compares above its name, its creator and best 3 with medals, and no summary, date, topic or worst', async () => {
    const data: NavMethods = {
      methods: [{ ...method, variants: [] } as NavMethods['methods'][number]],
      evals: [
        {
          label: 'Varied Deception',
          slug: 'varied-deception',
          href: '/evaluations/varied-deception',
          creator: 'Apollo Research',
          date: '2026-06',
          summary: 'Tests if lie detectors find the lies.',
          topic: 'Honesty',
          compares: {
            key: 'topic:honesty',
            label: 'Honesty',
            href: null,
            tagline: null,
            about: 'Compares LLM Monitors and Probes.',
            topic: true,
          },
          worst: [leader('Linear', '0.61')],
          best: [leader('Apollo Probe', '0.845')],
          top: [leader('Apollo Probe', '0.845'), leader('DYL Probe', '0.81')],
        },
      ],
    };
    await open(data);
    expect(screen.getByText('Apollo Research')).toBeTruthy();
    expect(screen.queryByText(/Jun 2026/)).toBeNull();
    // Only above the name: the row does not also show its topic.
    expect(screen.getAllByText('Honesty')).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'Honesty' })).toBeNull();
    expect(screen.queryByText('Tests if lie detectors find the lies.')).toBeNull();
    expect(screen.getByText('Apollo Probe')).toBeTruthy();
    expect(screen.getByText('DYL Probe')).toBeTruthy();
    expect(screen.getByLabelText('Rank 1')).toBeTruthy();
    expect(screen.queryByText('Linear')).toBeNull();
  });

  it('keeps the order of the evals, as on the Methods page', async () => {
    const compared = (slug: string, key: string, updated: string) => ({
      label: slug,
      slug,
      href: `/evaluations/${slug}`,
      creator: null,
      topic: null,
      worst: [],
      best: [],
      compares: { key, label: key, href: null, tagline: null, about: '' },
      updated,
    });
    await open({
      methods: [{ ...method, variants: [] }],
      evals: [
        compared('readout', 'lenses', '2026-11-03T12:06:43.315Z'),
        compared('bench', 'saes', '2026-12-01T00:00:00.000Z'),
        compared('swap', 'lenses', '2026-11-03T12:06:43.407Z'),
      ],
    });
    const names = screen.getAllByRole('link', { name: /^(readout|bench|swap)$/ }).map((a) => a.textContent);
    expect(names).toEqual(['readout', 'bench', 'swap']);
  });

  it('shows a suite with its medals overall, and its evals as a tree under it', async () => {
    const suite = {
      slug: 'saebench',
      label: 'SAEBench',
      summary: '',
      creator: 'Karvonen et al.',
      date: null,
      order: [],
    };
    const sae = { key: '/methods/sae', label: 'Sparse Autoencoders', href: '/methods/sae', tagline: null, about: '' };
    const ev = (slug: string, first: string) => ({
      label: `SAEBench ${slug}`,
      slug,
      href: `/evaluations/${slug}`,
      creator: null,
      topic: null,
      suite,
      compares: sae,
      worst: [],
      best: [leader(first, '0.9')],
    });
    await open({ methods: [method], evals: [ev('scr', 'TopK'), ev('tpp', 'TopK'), ev('absorption', 'ReLU')] });
    expect(screen.getByRole('link', { name: 'Sparse Autoencoders' })).toBeTruthy();
    const tree = screen.getByRole('list', { name: 'SAEBench evaluations' });
    expect(tree.querySelectorAll(':scope > li')).toHaveLength(3);
    // The suite's medals: the most first places first.
    const medals = tree.parentElement!.querySelector('ol')!;
    expect([...medals.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['TopK', 'ReLU']);
  });

  it('skips evals in an older form that the browser kept', async () => {
    await open({
      benchmarks: [{ label: 'Old Benchmark', href: '/x', topic: 'Honesty', metric: 'AUROC', top: [] }],
      evals: [{ label: 'Old Eval', href: '/y', top: [] }],
    });
    expect(screen.queryByText('Old Benchmark')).toBeNull();
    expect(screen.queryByText('Old Eval')).toBeNull();
  });
});
