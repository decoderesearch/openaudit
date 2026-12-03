'use client';

import {
  approveChangeAction,
  draftItemAction,
  editChangeAction,
  pushResearchAction,
  rejectChangeAction,
  researchPlanAction,
  type PlanResult,
  type ReviewResult,
} from '@/app/admin/sync/research-actions';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { ReviewChange, ReviewItem } from '@/lib/server/research-review';
import { cn } from '@/lib/utils';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';

type Act = (key: string, run: () => Promise<ReviewResult>, done: string) => void;

const small = 'h-6 px-2 text-[11px]';
/** A note of `check` with the page's text diff (scripts/watch.ts). Other notes tell why an item is listed. */
const PAGE_DIFF = /^(Added|Removed):\n/;
const TYPE_LABEL: Record<ReviewChange['type'], string> = {
  incident: 'New incident',
  event: 'Timeline event',
  commitment: 'Commitment event',
};

/** Admins only, on a local server. Each open watch item with a drafted change, and a row for each
 * change. A pill shows the other open items: the watch has not drafted them (for example, the
 * triage is unsure). One click dismisses these. */
export function ResearchReview({ initial }: { initial: ReviewItem[] }) {
  const [items, setItems] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState('');
  const [showEmpty, setShowEmpty] = useState(false);
  const [, start] = useTransition();
  const act: Act = (key, run, done) => {
    setBusy(key);
    start(async () => {
      const r = await run();
      if (r.items) setItems(r.items);
      setLog(r.output);
      setBusy(null);
      if (r.ok) toast.success(done);
      else toast.error(r.output.split('\n').slice(-6).join('\n') || 'The command failed.', { duration: 20000 });
    });
  };
  const open = items.reduce((n, i) => n + (i.draft?.changes.filter((c) => c.status === 'new').length ?? 0), 0);
  const review = items.filter((i) => i.draft?.changes.length);
  const empty = items.filter((i) => !i.draft?.changes.length);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500">
          {open
            ? `${open} drafted changes to review. Approve writes the change into its seed file and imports the research and commitments into this database.`
            : 'Nothing to review.'}
        </p>
        {empty.length > 0 && (
          <button
            type="button"
            aria-pressed={showEmpty}
            title="Open items that the watch has not drafted"
            onClick={() => setShowEmpty(!showEmpty)}
            className={cn(
              'flex h-6 cursor-pointer items-center gap-x-1 rounded-full px-2.5 text-[11px] font-medium',
              showEmpty
                ? 'bg-slate-600 text-white hover:bg-slate-700'
                : 'bg-slate-200 text-slate-700 hover:bg-slate-300',
            )}
          >
            Without Changes
            <span className="tabular-nums opacity-60">{empty.length}</span>
          </button>
        )}
      </div>
      {[...review, ...(showEmpty ? empty : [])].map((i) => (
        <ItemCard key={i.id} item={i} act={act} busy={busy} />
      ))}
      {log && (
        <details className="rounded-md border border-slate-200 bg-white p-2 text-xs">
          <summary className="cursor-pointer text-slate-600">Output of the last command</summary>
          <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap text-slate-700">{log}</pre>
        </details>
      )}
    </div>
  );
}

function ItemCard({ item: i, act, busy }: { item: ReviewItem; act: Act; busy: string | null }) {
  const [adding, setAdding] = useState(false);
  const changes = i.draft?.changes ?? [];
  const decided = changes.some((c) => c.status !== 'new');
  const template = JSON.stringify(
    i.kind === 'commitment'
      ? { type: 'commitment', org: i.org, commitment: '', summary: '', record: {} }
      : { type: 'incident', org: i.org, record: {} },
    null,
    2,
  );
  const reject = () => {
    const reason = changes.length
      ? window.prompt('Why do you reject this item? (optional)')
      : 'Dismissed: no drafted changes.';
    // Cancel gives null. A blank reason is fine.
    if (reason !== null)
      act(
        `${i.id}:reject`,
        () => rejectChangeAction(i.id, null, reason),
        changes.length ? 'Rejected the item.' : 'Dismissed the item.',
      );
  };
  return (
    <div className="rounded-md border border-slate-200 bg-white text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 p-2">
        <div className="min-w-60 flex-1">
          <div className="text-slate-500">
            <span className="font-medium text-slate-700">{i.kind}</span> · {i.org ?? 'no organization'} · found{' '}
            {i.createdAt.slice(0, 10)}
          </div>
          <a
            href={i.url ?? undefined}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-slate-800 hover:underline"
          >
            {i.title}
          </a>
          {i.triage && (
            <div className="text-slate-500">
              Triage: {i.triage.decision}
              {i.triage.update ? ` (${i.triage.update})` : ''}: {i.triage.reason}
            </div>
          )}
          {i.draft?.note && (
            <div className="mt-1 text-slate-600">
              Drafter{i.draft.model ? ` (${i.draft.model})` : ''}: {i.draft.note}
            </div>
          )}
          {i.kind === 'commitment' && i.note && (
            <details className="mt-1">
              <summary className="cursor-pointer text-slate-500">
                {PAGE_DIFF.test(i.note) ? 'Text that changed on the source page' : 'Why the watch listed it'}
              </summary>
              <pre className="max-h-60 overflow-auto whitespace-pre-wrap text-slate-600">{i.note}</pre>
            </details>
          )}
        </div>
        <div className="flex shrink-0 gap-1">
          {!decided && (
            <Button
              variant="outline"
              size="sm"
              className={small}
              disabled={!!busy || !i.org}
              onClick={() =>
                act(`${i.id}:draft`, () => draftItemAction(i.id), 'Drafted the item. With no changes, it closes.')
              }
            >
              {busy === `${i.id}:draft` ? 'Drafting…' : i.draft ? 'Draft again' : 'Draft'}
            </Button>
          )}
          <Button variant="outline" size="sm" className={small} disabled={!!busy} onClick={() => setAdding(!adding)}>
            Add change
          </Button>
          <Button variant="outline" size="sm" className={small} disabled={!!busy} onClick={reject}>
            {changes.length
              ? busy === `${i.id}:reject`
                ? 'Rejecting…'
                : 'Reject item'
              : busy === `${i.id}:reject`
                ? 'Dismissing…'
                : 'Dismiss'}
          </Button>
        </div>
      </div>
      {adding && (
        <JsonEditor
          initial={template}
          busy={busy === `${i.id}:add`}
          onCancel={() => setAdding(false)}
          onSave={(json) => {
            setAdding(false);
            act(`${i.id}:add`, () => editChangeAction(i.id, null, json), 'Added the change.');
          }}
        />
      )}
      {changes.length ? (
        <div className="divide-y divide-slate-100">
          {changes.map((c, n) => (
            <ChangeRow key={n} item={i} change={c} n={n} act={act} busy={busy} />
          ))}
        </div>
      ) : (
        <p className="p-2 text-slate-500">
          {i.draft?.unread
            ? 'The watch could not read a full source, so there are no changes to our data.'
            : i.draft
              ? 'The drafter proposes no changes to our data.'
              : 'No draft yet.'}
        </p>
      )}
    </div>
  );
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

type Rec = {
  title?: string;
  date?: string;
  severity?: string;
  kind?: string;
  summary?: string;
  description?: string;
  sources?: (string | { url?: string; title?: string; publisher?: string })[];
  state?: { level?: string };
  quote?: { text?: string };
};

function ChangeRow({
  item,
  change: c,
  n,
  act,
  busy,
}: {
  item: ReviewItem;
  change: ReviewChange;
  n: number;
  act: Act;
  busy: string | null;
}) {
  const [editing, setEditing] = useState(false);
  const r = c.record as Rec;
  const key = `${item.id}:${n}`;
  const where = c.type === 'event' ? c.incident : c.type === 'commitment' ? c.commitment : undefined;
  const reject = () => {
    const reason = window.prompt('Why do you reject this change? (optional)');
    if (reason !== null) act(`${key}:reject`, () => rejectChangeAction(item.id, n, reason), 'Rejected the change.');
  };
  return (
    <div className={cn('p-2', c.status !== 'new' && 'bg-slate-50 opacity-60')}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="w-40 shrink-0 text-slate-500">
          <div className="font-medium text-slate-700">{TYPE_LABEL[c.type]}</div>
          {where && <div className="font-mono break-all">{where}</div>}
          <div>{r.date ?? 'no date'}</div>
          {r.severity && <div>Severity: {r.severity}</div>}
          {r.kind && <div>Kind: {r.kind}</div>}
          {r.state?.level && <div>Level: {r.state.level}</div>}
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-medium text-slate-800">{r.title ?? '(no title)'}</div>
          {(r.summary ?? r.description) && <p className="mt-0.5 text-slate-600">{r.summary ?? r.description}</p>}
          {r.quote?.text && (
            <blockquote className="mt-1 border-l-2 border-slate-200 pl-2 text-slate-500">{r.quote.text}</blockquote>
          )}
          {c.summary && <p className="mt-1 text-slate-500">New summary: {c.summary}</p>}
          <ul className="mt-1 flex flex-wrap gap-x-3 text-sky-700">
            {(r.sources ?? []).map((s, k) => {
              const url = typeof s === 'string' ? s : s.url;
              const label = typeof s === 'string' ? hostOf(s) : (s.publisher ?? s.title ?? url);
              return (
                <li key={k}>
                  <a href={url} target="_blank" rel="noreferrer" className="hover:underline">
                    {label}
                  </a>
                </li>
              );
            })}
          </ul>
          {c.problems?.map((p) => (
            <div key={p} className="mt-1 text-rose-700">
              Problem: {p}
            </div>
          ))}
          {c.warnings?.map((w) => (
            <div key={w} className="mt-1 text-amber-700">
              Check: {w}
            </div>
          ))}
        </div>
        <div className="flex shrink-0 gap-1">
          {c.status === 'new' ? (
            <>
              <Button
                size="sm"
                className={small}
                disabled={!!busy || !!c.problems?.length}
                onClick={() =>
                  act(`${key}:approve`, () => approveChangeAction(item.id, n), 'Approved: in the seed file and on dev.')
                }
              >
                {busy === `${key}:approve` ? 'Approving…' : 'Approve'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className={small}
                disabled={!!busy}
                onClick={() => setEditing(!editing)}
              >
                Edit
              </Button>
              <Button variant="outline" size="sm" className={small} disabled={!!busy} onClick={reject}>
                {busy === `${key}:reject` ? 'Rejecting…' : 'Reject'}
              </Button>
            </>
          ) : (
            <span className="font-medium text-slate-600">
              {c.status === 'approved' ? 'Approved' : `Rejected${c.reason ? `: ${c.reason}` : ''}`}
            </span>
          )}
        </div>
      </div>
      {editing && (
        <JsonEditor
          initial={c.json}
          busy={busy === `${key}:edit`}
          onCancel={() => setEditing(false)}
          onSave={(json) => {
            setEditing(false);
            act(`${key}:edit`, () => editChangeAction(item.id, n, json), 'Saved the change.');
          }}
        />
      )}
    </div>
  );
}

function JsonEditor({
  initial,
  busy,
  onSave,
  onCancel,
}: {
  initial: string;
  busy: boolean;
  onSave: (json: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  return (
    <div className="flex flex-col gap-1 p-2">
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
        className="max-h-[32rem] font-mono text-[11px] md:text-[11px]"
      />
      <div className="flex gap-1">
        <Button size="sm" className={small} disabled={busy} onClick={() => onSave(text)}>
          {busy ? 'Saving…' : 'Save and check'}
        </Button>
        <Button variant="outline" size="sm" className={small} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Admins only. Shows what production lacks, then imports the research seed files there. */
export function ResearchPush() {
  const [plan, setPlan] = useState<PlanResult | null>(null);
  const [pending, start] = useTransition();
  const [step, setStep] = useState<'plan' | 'push' | null>(null);
  const check = () => {
    setStep('plan');
    start(async () => {
      const r = await researchPlanAction();
      setPlan(r);
      setStep(null);
      if (!r.ok) toast.error(r.output.split('\n').slice(-6).join('\n'), { duration: 20000 });
    });
  };
  const push = () => {
    if (!plan?.changes) return;
    const text =
      `Import the research and commitment seed files into production? The plan has ${plan.changes} creates, updates and deletes.\n\n` +
      'This writes to the production database.';
    if (!window.confirm(text)) return;
    setStep('push');
    start(async () => {
      const r = await pushResearchAction();
      if (!r.ok) {
        setStep(null);
        setPlan(r);
        return void toast.error(r.output.split('\n').slice(-6).join('\n'), { duration: 20000 });
      }
      toast.success(`Pushed ${r.changes} changes to production.`);
      setPlan(await researchPlanAction());
      setStep(null);
    });
  };
  return (
    <div className="flex flex-col gap-2 rounded-md border border-slate-200 bg-white p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-600">
          Compares the research and commitment seed files with production. The push imports all of them, with the
          deletes, also changes that were not approved here.
        </p>
        <div className="flex gap-1">
          <Button variant="outline" size="sm" disabled={pending} onClick={check}>
            {step === 'plan' ? 'Checking…' : 'Check production'}
          </Button>
          <Button size="sm" disabled={pending || !plan?.ok || !plan.changes} onClick={push}>
            {step === 'push'
              ? 'Pushing…'
              : plan?.ok && !plan.changes
                ? 'Production is the same'
                : 'Push all to production'}
          </Button>
        </div>
      </div>
      {plan && (
        <pre className="max-h-80 overflow-auto rounded bg-slate-50 p-2 text-xs whitespace-pre-wrap text-slate-700">
          {plan.ok ? plan.lines?.join('\n') || 'No plan lines.' : plan.output}
        </pre>
      )}
    </div>
  );
}
