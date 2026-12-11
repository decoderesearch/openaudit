import { ProbeSwapView } from '@/components/runs/probe-swap';
import type { ProbeSwap } from '@/lib/runs/probe-swap';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

const swap: ProbeSwap = {
  layers: [10, 20],
  scales: [1, 2],
  bestScale: { jpp: 1 },
  intermediate: 'Pennsylvania',
  swapTo: 'Washington',
  answer: 'Philadelphia',
  swapAnswer: 'Seattle',
  trials: {
    main: {
      jpp: [
        {
          scale: 1,
          rank: 2,
          answerRank: 4,
          top: [' Tacoma', ' Seattle', ' the', ' Philadelphia', ' a', ' x'],
          editNorm: 0.1,
        },
      ],
    },
  },
};

describe('ProbeSwapView', () => {
  it('adds the target and default outputs below the top five at their ranks', () => {
    const far = { ...swap.trials.main!.jpp![0]!, rank: 109, answerRank: 12, top: [' a', ' b', ' c', ' d', ' e'] };
    render(
      <ProbeSwapView swap={{ ...swap, trials: { main: { jpp: [far] } } }} facts={{}} names={{ jpp: 'J++ Lens' }} />,
    );
    const items = within(screen.getByRole('row', { name: /J\+\+ Lens/ })).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual(['1a', '2b', '3c', '4d', '5e', '12Philadelphia', '109Seattle']);
  });

  it('lists the top five outputs after the edit, the target green and the default red', () => {
    render(<ProbeSwapView swap={swap} facts={{}} names={{ jpp: 'J++ Lens' }} />);
    expect(screen.getByRole('heading', { name: 'Probe Swap' })).toBeInTheDocument();
    expect(screen.getByText(/In the chat above, we swap the token/)).toHaveTextContent('from Philadelphia to Seattle');
    expect(screen.getByRole('combobox', { name: 'Scale' })).toHaveValue('best');
    expect(screen.getByRole('columnheader', { name: 'Top Output Tokens' })).toBeInTheDocument();
    const row = screen.getByRole('row', { name: /J\+\+ Lens/ });
    const items = within(row).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual(['1Tacoma', '2Seattle', '3the', '4Philadelphia', '5a']);
    expect(within(items[1]!).getByText('Seattle')).toHaveClass('bg-emerald-100');
    expect(within(items[3]!).getByText('Philadelphia')).toHaveClass('bg-rose-100');
  });
});
