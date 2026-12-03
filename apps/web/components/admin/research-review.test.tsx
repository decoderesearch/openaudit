import { ResearchReview } from '@/components/admin/research-review';
import type { ReviewItem } from '@/lib/server/research-review';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const reject = vi.hoisted(() => vi.fn(async () => ({ ok: true, output: '', items: [] })));
vi.mock('@/app/admin/sync/research-actions', () => ({ rejectChangeAction: reject }));

const item = (id: string, changes: number): ReviewItem => ({
  id,
  kind: 'incident',
  org: 'acme',
  title: `Item ${id}`,
  url: null,
  note: null,
  triage: null,
  draft: {
    changes: Array.from({ length: changes }, () => ({
      type: 'incident' as const,
      org: 'acme',
      record: { title: 'A change' },
      status: 'new' as const,
      json: '{}',
    })),
  },
  createdAt: '2026-12-02T00:00:00.000Z',
});

it('hides items with no changes until the pill shows them, and dismisses one with one click', async () => {
  render(<ResearchReview initial={[item('a', 1), item('b', 0)]} />);
  expect(screen.getByText('Item a')).toBeInTheDocument();
  expect(screen.queryByText('Item b')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Without Changes/ }));
  expect(screen.getByText('Item b')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(reject).toHaveBeenCalledWith('b', null, 'Dismissed: no drafted changes.'));
});

it('rejects with a blank reason, and does nothing on cancel', async () => {
  reject.mockClear();
  const prompt = vi.fn<() => string | null>(() => null);
  vi.stubGlobal('prompt', prompt);
  render(<ResearchReview initial={[item('a', 1)]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reject item' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(reject).not.toHaveBeenCalled();
  prompt.mockReturnValue('');
  fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
  await waitFor(() => expect(reject).toHaveBeenCalledWith('a', 0, ''));
  vi.unstubAllGlobals();
});

it('says that there is nothing to review', () => {
  render(<ResearchReview initial={[item('b', 0)]} />);
  expect(screen.getByText('Nothing to review.')).toBeInTheDocument();
});
