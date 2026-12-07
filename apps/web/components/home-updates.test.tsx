import type { SiteFeedEntry } from '@/lib/server/site-events';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SiteFeedRow } from './home-updates';

vi.mock('@/components/link', () => ({
  default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));

const base = { key: 'k', date: '2026-11-03', href: '/evaluations/ev', title: 'Eval' };

describe('SiteFeedRow', () => {
  it('shows a new version with its eval link, version and changes', () => {
    const e: SiteFeedEntry = { ...base, kind: 'new_eval_version', eval: 'ev', version: '2026-10.1', text: 'New runs.' };
    render(<SiteFeedRow entry={e} />);
    expect(screen.getByText('New Evaluation Version')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Eval' });
    expect(link.getAttribute('href')).toBe('/evaluations/ev');
    expect(link.hasAttribute('data-row-link')).toBe(true);
    expect(screen.getByText('2026-10.1')).toBeTruthy();
    expect(screen.getByText('New runs.')).toBeTruthy();
  });

  it('shows a new leader with the new and old #1 and their scores', () => {
    const e: SiteFeedEntry = {
      ...base,
      kind: 'new_leader',
      eval: 'ev',
      metric: 'AUROC',
      new: { label: 'JumpReLU', href: '/methods/sae/jumprelu', score: '0.910' },
      old: { label: 'TopK', href: '/methods/sae/topk', score: '0.900' },
    };
    render(<SiteFeedRow entry={e} />);
    expect(screen.getByRole('link', { name: 'JumpReLU' }).getAttribute('href')).toBe('/methods/sae/jumprelu');
    expect(screen.getByRole('link', { name: 'TopK' })).toBeTruthy();
    expect(screen.getByText('0.910')).toBeTruthy();
    expect(screen.getByText('0.900')).toBeTruthy();
  });

  it('shows a new method with links to its variants', () => {
    const e: SiteFeedEntry = {
      ...base,
      kind: 'new_method',
      href: '/methods/lenses',
      title: 'Lenses',
      variants: [
        { label: 'Logit Lens', href: '/methods/lenses/logit', medals: [] },
        { label: 'J++ Lens', href: '/methods/lenses/jpp', medals: [1, 2] },
      ],
    };
    render(<SiteFeedRow entry={e} />);
    expect(screen.getByRole('link', { name: 'Lenses' }).getAttribute('href')).toBe('/methods/lenses');
    expect(screen.getByRole('link', { name: 'J++ Lens' }).getAttribute('href')).toBe('/methods/lenses/jpp');
    expect(screen.getByText('🥇🥈')).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Logit Lens', 'J++ Lens🥇🥈']);
  });

  it('shows a new variant with its place on each eval, and its text in full', () => {
    const text = 'A long summary. '.repeat(20).trim();
    const e: SiteFeedEntry = {
      ...base,
      kind: 'new_variant',
      href: '/methods/probes/dyl',
      title: 'DYL',
      text,
      method: { label: 'Probes', href: '/methods/probes' },
      results: [
        { slug: 'liars', label: 'Liars', place: 1, of: 6, score: '0.910' },
        { slug: 'spies', label: 'Spies', place: 5, of: 9, score: '0.420' },
      ],
    };
    render(<SiteFeedRow entry={e} />);
    expect(screen.getByText(text).className).not.toContain('line-clamp');
    const items = screen.getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual(['Liars🥇 · 0.910', 'Spies5th of 9 · 0.420']);
    expect(screen.getByRole('link', { name: 'Liars' }).getAttribute('href')).toBe('/evaluations/liars');
  });
});
