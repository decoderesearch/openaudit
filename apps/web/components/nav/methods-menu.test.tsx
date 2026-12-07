import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MethodsMenu } from './methods-menu';

vi.mock('@/components/link', () => ({
  default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));

const method = { label: 'Probes', href: '/methods/probes', group: 'white_box', summary: 'Reads activations.' };

async function open(data: unknown) {
  vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, json: () => Promise.resolve(data) }));
  render(<MethodsMenu active={false} methods={null} />);
  fireEvent.keyDown(screen.getByRole('link', { name: /Methods/ }), { key: 'ArrowDown' });
  await screen.findByText('Probes');
}

afterEach(() => vi.unstubAllGlobals());

describe('MethodsMenu', () => {
  it('shows the variants of each method, with medal icons and author, and no summary or date', async () => {
    const variants = [
      {
        label: 'Did-You-Lie Probe',
        href: '/methods/probes/dyl',
        summary: 'Asks "did you lie?".',
        author: 'Cooney, Africa and Irving',
        date: '2026-06',
        medals: [{ label: 'Varied Deception', slug: 'varied-deception', place: 2 }],
      },
    ];
    await open({ methods: [{ ...method, variants }], evals: [] });
    const link = screen.getByRole('link', { name: 'Did-You-Lie Probe' });
    expect(link.getAttribute('href')).toBe('/methods/probes/dyl');
    expect(screen.queryByText('Asks "did you lie?".')).toBeNull();
    expect(screen.getByText('Cooney, Africa and Irving')).toBeTruthy();
    expect(screen.queryByText(/Jun 2026/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Varied Deception' })).toBeNull();
    expect(screen.getByLabelText('Rank 2 in Varied Deception').textContent).toBe('🥈');
    expect(screen.queryByText('Reads activations.')).toBeNull();
    expect(screen.getByRole('link', { name: 'Probes' })).toBeTruthy();
  });

  it('skips methods with no variants list, and shows no evals (they are in the Evaluations menu)', async () => {
    await open({
      methods: [method],
      evals: [
        {
          label: 'Some Eval',
          slug: 'some',
          href: '/evaluations/some',
          creator: null,
          topic: null,
          worst: [],
          best: [],
        },
      ],
    });
    expect(screen.queryByText('Some Eval')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Method Evaluations' })).toBeNull();
  });
});
