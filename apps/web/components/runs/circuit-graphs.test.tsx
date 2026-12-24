import type { CircuitGraphs } from '@/lib/runs/circuit-graphs';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CircuitGraphsView } from './circuit-graphs';

const names = { plt: 'Per-Layer Transcoder', clt: 'Cross-Layer Transcoder', skip: 'Skip PLT' };
const g = (replacement: number, klTarget?: number) => ({
  replacement,
  completeness: 0.9,
  ...(klTarget === undefined ? {} : { klTarget, klMean: klTarget / 2, top1Target: 0, top1Mean: 0.5 }),
});
const graphs = (withKl: boolean): CircuitGraphs => ({
  layers: 2,
  settings: { mlp: 'MLP errors only' },
  variants: {
    plt: { mlp: g(0.7, withKl ? 5 : undefined) },
    clt: { mlp: g(0.6, withKl ? 4 : undefined) },
    skip: { mlp: g(0.5, withKl ? 3 : undefined) },
  },
});
const order = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((r) => r.querySelector('td')?.textContent);

describe('CircuitGraphsView', () => {
  it('shows the KL at the target token, sorts it lowest first, and keeps replacement score first', () => {
    render(<CircuitGraphsView graphs={graphs(true)} names={names} />);
    expect(order()).toEqual(['Per-Layer Transcoder', 'Cross-Layer Transcoder', 'Skip PLT']);
    expect(screen.getByText('5.000')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'KL at Target Token' }));
    expect(order()).toEqual(['Skip PLT', 'Cross-Layer Transcoder', 'Per-Layer Transcoder']);
    expect(screen.getByText(/The KL values are for this prompt only/)).toBeTruthy();
    expect(screen.queryByText(/is not shown per prompt/)).toBeNull();
  });

  it('has no KL column without prompt KL, and says where the KL is', () => {
    render(<CircuitGraphsView graphs={graphs(false)} names={names} />);
    expect(screen.queryByRole('button', { name: 'KL at Target Token' })).toBeNull();
    expect(screen.getByText(/is not shown per prompt/)).toBeTruthy();
  });
});
