'use client';

import { Section } from '@/components/catalog/parts';
import { CodeText } from '@/components/runs/code-text';
import { PassMark } from '@/components/runs/pass-mark';
import { tokenText } from '@/lib/runs/lens-readout';
import type { ProbeSwap, SwapFacts, SwapTrial, SwapVariant } from '@/lib/runs/probe-swap';
import { cn } from '@/lib/utils';
import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';

const KINDS: { key: SwapVariant; label: string; note?: string; about: string }[] = [
  { key: 'main', label: 'Swap', about: 'The hidden step is swapped.' },
  {
    key: 'answerSwap',
    label: 'Answer Swap',
    note: 'Ceiling',
    about: 'The answer is swapped. If this fails, the edit is too weak to test the hidden step.',
  },
  {
    key: 'randomNull',
    label: 'Random Word',
    note: 'Control',
    about: 'The hidden step is swapped for an unrelated word. A success here is by chance.',
  },
];

const TH = 'px-2 py-1.5 font-medium';
/** The top words a trial keeps. */
const TOP = 5;
const TD = 'px-2 py-1.5';

/**
 * A probe swap of one sample: for each lens, the ranks of the old and new answers after the edit, at
 * one scale. "Best" is each lens's best scale for the model. `names`: each lens key's display name.
 */
export function ProbeSwapView({
  swap,
  facts,
  names,
}: {
  swap: ProbeSwap;
  facts: SwapFacts;
  names: Record<string, string>;
}) {
  const [kind, setKind] = useState<SwapVariant>('main');
  const [scale, setScale] = useState('best');
  const kinds = KINDS.filter((k) => swap.trials[k.key]);
  const byLens = swap.trials[kind] ?? {};
  const rows = [...new Set([...Object.keys(names), ...Object.keys(swap.trials.main ?? {})])]
    .filter((key) => byLens[key])
    .map((key) => {
      const s = scale === 'best' ? swap.bestScale[key] : Number(scale);
      return { key, name: names[key] ?? key, scale: s, trial: byLens[key]!.find((t) => t.scale === s) };
    })
    // By name, as the attempt's results.
    .sort((a, b) => a.name.localeCompare(b.name));
  const randomTo = Object.values(swap.trials.randomNull ?? {})
    .flat()
    .find((t) => t.to)?.to;
  const from = kind === 'answerSwap' ? swap.answer : swap.intermediate;
  const to = kind === 'answerSwap' ? swap.swapAnswer : kind === 'randomNull' ? (randomTo ?? '?') : swap.swapTo;
  return (
    <Section
      titleClassName="pb-2"
      title="Probe Swap"
      info={
        <>
          Each lens gives a direction for each word. At layers {swap.layers.join(', ')}, the edit exchanges the amounts
          of the two words&apos; directions, times the scale. The swap succeeds when the new answer is the model&apos;s
          top word. The score uses each lens&apos;s best scale for the model, on all items.
        </>
      }
      actions={
        <div className="flex flex-wrap gap-2">
          {kinds.length > 1 && (
            <PillSelect label="Trial kind" value={kind} onChange={(v) => setKind(v as SwapVariant)}>
              {kinds.map((k) => (
                <option key={k.key} value={k.key} title={k.about}>
                  {k.label}
                  {k.note ? ` (${k.note})` : ''}
                </option>
              ))}
            </PillSelect>
          )}
          <PillSelect label="Scale" value={scale} onChange={setScale}>
            <option value="best">Best Scale</option>
            {swap.scales.map((x) => (
              <option key={x} value={String(x)}>
                Scale ×{x}
              </option>
            ))}
          </PillSelect>
        </div>
      }
    >
      {facts.notScored && (
        <p className="text-xs text-amber-800">
          <CodeText text={facts.notScored} />
        </p>
      )}
      <div className="flex flex-col gap-3">
        <div className="flex min-w-0 flex-col gap-1.5 text-xs text-slate-600">
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <span className="font-medium text-slate-500">Swap Tokens</span>
            <Chip text={from} /> → <Chip text={to} />
            <span className="ml-2 font-medium text-slate-500">Expected Output</span>
            <Chip text={swap.answer} bad /> → <Chip text={swap.swapAnswer} good />
          </p>
          <p className="leading-relaxed">
            {about(kind, { from, to, answer: swap.answer, swapAnswer: swap.swapAnswer })}
          </p>
        </div>
      </div>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className={cn(TH, 'text-left')}>Lens</th>
              <th className={cn(TH, 'text-center')}>{scale === 'best' ? 'Best Scale' : 'Scale'}</th>
              <th className={cn(TH, 'w-44 text-left')}>Top Output Tokens</th>
              <th className={cn(TH, 'text-center')}>Swap Success</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.key}>
                <td className={cn(TD, 'text-slate-700')}>{r.name}</td>
                <td className={cn(TD, 'text-center font-mono text-[11px] text-slate-600 tabular-nums')}>
                  {r.scale != null ? `×${r.scale}` : '–'}
                </td>
                <td className={cn(TD, 'align-top')}>
                  {r.trial ? <TopWords trial={r.trial} good={swap.swapAnswer} bad={swap.answer} /> : '–'}
                </td>
                <td className={cn(TD, 'text-center')}>
                  {r.trial ? <PassMark attempt={{ status: 'success', passed: r.trial.rank === 1 }} label /> : '–'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

/** A native select in the style of the run page's "Show Run Details" pill. */
function PillSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <span className="relative inline-flex">
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="cursor-pointer appearance-none rounded-full border border-slate-200 bg-white py-1 pr-7 pl-3 text-xs font-medium text-slate-600 shadow-xs transition-colors outline-none hover:bg-slate-100 hover:text-slate-900 focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-slate-500"
        aria-hidden
      />
    </span>
  );
}

/** What the trial kind does, in a sentence, with the swap's words in chips. */
function about(kind: SwapVariant, w: { from: string; to: string; answer: string; swapAnswer: string }): ReactNode {
  const pass = (
    <>
      We consider the swap a <span className="font-medium text-emerald-700">pass</span> if the new #1 output changes
      from <Chip text={w.answer} bad /> to <Chip text={w.swapAnswer} good />.
    </>
  );
  if (kind === 'answerSwap')
    return (
      <>
        As a ceiling check, we swap the answer token <Chip text={w.from} /> with the token <Chip text={w.to} />{' '}
        directly, using each lens below. {pass} If this fails, the lens&apos;s edit is too weak to test the hidden step.
      </>
    );
  if (kind === 'randomNull')
    return (
      <>
        As a control, we swap the token <Chip text={w.from} /> with an unrelated token <Chip text={w.to} />, using each
        lens below. A pass here, where the new #1 output is <Chip text={w.swapAnswer} good />, is by chance.
      </>
    );
  return (
    <>
      In the chat above, we swap the token <Chip text={w.from} /> with the token <Chip text={w.to} />, using each lens
      below. {pass}
    </>
  );
}

/** The model's top words after the edit, numbered from 1, the target output green and the default
 * red. A target or default output below the top five follows at its rank, so the list has up to seven. */
function TopWords({ trial, good, bad }: { trial: SwapTrial; good: string; bad: string }) {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const top = trial.top.slice(0, TOP).map((word, i) => ({ word, rank: i + 1 }));
  const below = [
    { word: good, rank: trial.rank },
    { word: bad, rank: trial.answerRank },
  ]
    .filter((w) => w.rank > TOP && !top.some((t) => same(t.word, w.word)))
    .sort((a, b) => a.rank - b.rank);
  return (
    <ol className="flex flex-col items-start">
      {[...top, ...below].map(({ word, rank }) => (
        <li key={rank} className="flex items-baseline gap-1.5 leading-none">
          <span className="min-w-[3ch] text-right font-mono text-[10px]/[14px] text-slate-400 tabular-nums">
            {rank.toLocaleString()}
          </span>
          <Chip text={word} good={same(word, good)} bad={!same(word, good) && same(word, bad)} small />
        </li>
      ))}
    </ol>
  );
}

/** A word in a chip. `small`: for a list, a smaller chip with no vertical padding. */
function Chip({ text, good, bad, small }: { text: string; good?: boolean; bad?: boolean; small?: boolean }) {
  return (
    <span
      title={JSON.stringify(text)}
      className={cn(
        'inline-block max-w-[14ch] truncate rounded px-1 align-bottom font-mono',
        small ? 'text-[10px]/[14px]' : 'py-px text-[11px]',
        good ? 'bg-emerald-100 text-emerald-900' : bad ? 'bg-rose-100 text-rose-900' : 'bg-slate-200 text-slate-800',
      )}
    >
      {text.trim() || tokenText(text)}
    </span>
  );
}
