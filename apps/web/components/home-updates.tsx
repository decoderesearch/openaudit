'use client';

import { Meter } from '@/components/deploymeter/meter';
import { EvalLink } from '@/components/eval-link';
import { HOME_HEAD } from '@/components/home-models';
import { InfiniteFeed, lined } from '@/components/infinite-feed';
import Link from '@/components/link';
import { TopThree } from '@/components/top-three';
import type { FeedPage } from '@/lib/feed';
import { shortCount } from '@/lib/feed';
import { MEDALS, ordinal, placeText } from '@/lib/methods';
import type { FeedAudit, FeedVariant, SiteFeedEntry, VariantResult } from '@/lib/server/site-events';
import type { SiteEventKind } from '@/lib/site-events';
import { cn } from '@/lib/utils';
import { MessageSquareWarning } from 'lucide-react';

/** Each kind's name, where the entry is not known. The feed names an eval's subject: see `entryLabel`. */
export const SITE_EVENT_LABELS: Record<SiteEventKind, string> = {
  model_audited: 'New Model Evaluation Runs',
  new_eval: 'New Evaluation',
  new_eval_version: 'New Evaluation Version',
  new_method: 'New Method',
  new_variant: 'New Method Variant',
  new_leader: 'New Leader',
};

const NAME =
  'min-w-0 truncate text-[13px] font-semibold text-slate-800 group-hover/row:text-sky-800 group-hover/row:underline after:absolute after:inset-0';
const SMALL_LINK = 'relative z-10 text-slate-500 hover:text-sky-800 hover:underline';

/** The bulleted list under a new method or variant: a line each, the best placed first. */
const LIST = 'mt-2.5 ml-1 flex list-disc flex-col gap-y-0.5 pl-4 text-xs/snug text-slate-600 marker:text-slate-300';
const ITEM_LINK = 'relative z-10 font-medium hover:text-sky-800 hover:underline';

/** A new method's variants, a line each with its medals, the best medaled first. */
function Variants({ variants }: { variants: FeedVariant[] }) {
  return (
    <ul aria-label="Variants" className={cn(LIST, 'ml-[10%]')}>
      {variants.map((v) => (
        <li key={v.href}>
          <Link href={v.href} className={ITEM_LINK}>
            {v.label}
          </Link>
          {v.medals.length > 0 && <span className="ml-1">{v.medals.map((p) => MEDALS[p - 1]).join('')}</span>}
        </li>
      ))}
    </ul>
  );
}

/** A new variant's place on each method eval, a line each, the best first: a medal (or "4th of
 * 9"). A baseline is not ranked: "5th of 6 Baseline", the place it would take. */
function Results({ results }: { results: VariantResult[] }) {
  return (
    <ul aria-label="Results" className={cn(LIST, 'ml-[10%]')}>
      {results.map((r) => (
        <li key={r.slug}>
          <EvalLink slug={r.slug} className={ITEM_LINK}>
            {r.label}
          </EvalLink>
          {r.baseline ? (
            <span aria-label={`Baseline, would place ${r.place} of ${r.of}`} className="ml-2 text-slate-500">
              {ordinal(r.place)} of {r.of} <span className="text-slate-400">Baseline</span>
            </span>
          ) : (
            <span aria-label={`Rank ${r.place} of ${r.of}`} className="ml-2 text-slate-500">
              {r.place <= 3 ? placeText(r.place, r.of) : `${placeText(r.place, r.of)} of ${r.of}`}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A model audited: "Ran N Evaluations" below its name, and under that, a tenth of the row in, its
 * Deploymeter score and its flagged chats. */
function Audit({ audit: a, href, model }: { audit: FeedAudit; href: string; model: string }) {
  return (
    <>
      {a.evals > 0 && (
        <span className="text-[11px] text-slate-400">
          Ran {a.evals} {a.evals === 1 ? 'Evaluation' : 'Evaluations'}
        </span>
      )}
      <div className="mt-1.5 ml-[10%] flex items-center gap-x-4">
        <span className="relative z-10">
          <Meter score={a.meter} judges={a.judges} href={href} model={model} small />
        </span>
        {a.flagged > 0 && (
          <span className="flex items-center gap-x-1 text-[11px] font-semibold text-slate-500">
            <MessageSquareWarning aria-hidden className="size-3" strokeWidth={2.5} />
            {shortCount(a.flagged)} {a.flagged === 1 ? 'Flagged Chat' : 'Flagged Chats'}
          </span>
        )}
      </div>
    </>
  );
}

/** The line below the name: a variant's method ("Variant of Sparse Autoencoders"), the authors,
 * and who made a new version when it was someone else ("Gurnee et al. · Version by Leslie
 * Osei-Anane"). */
function Byline({ e }: { e: SiteFeedEntry }) {
  const text = [e.by, e.versionBy && `Version by ${e.versionBy}`].filter(Boolean).join(' · ');
  if (!text && !e.method) return null;
  return (
    <span className="truncate text-[11px] text-slate-400" title={text || undefined}>
      {e.method && (
        <>
          Variant of{' '}
          <Link href={e.method.href} className={SMALL_LINK}>
            {e.method.label}
          </Link>
          {text && ' · '}
        </>
      )}
      {text}
    </span>
  );
}

/** An entry's kind, with the subject of its eval: `New Method Evaluation Version`. A model's runs:
 * `Run` for one evaluation. */
export function entryLabel(e: SiteFeedEntry): string {
  if (e.kind === 'model_audited')
    return e.audit?.evals === 1 ? 'New Model Evaluation Run' : 'New Model Evaluation Runs';
  if ((e.kind === 'new_eval' || e.kind === 'new_eval_version') && e.subject) {
    const who = e.subject === 'method' ? 'Method' : 'Model';
    return e.kind === 'new_eval' ? `New ${who} Evaluation` : `New ${who} Evaluation Version`;
  }
  return SITE_EVENT_LABELS[e.kind];
}

/** One update: what kind it is, the model, eval or method, and its text in full. */
export function SiteFeedRow({ entry: e }: { entry: SiteFeedEntry }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="text-[9px] leading-3 font-bold tracking-wide text-slate-400 uppercase">{entryLabel(e)}</span>
      <span className="flex min-w-0 items-baseline gap-x-1.5">
        {e.eval ? (
          <EvalLink slug={e.eval} href={e.href} data-row-link className={NAME}>
            {e.title}
          </EvalLink>
        ) : (
          <Link href={e.href} data-row-link className={NAME}>
            {e.title}
          </Link>
        )}
        {e.version && <span className="shrink-0 font-mono text-[11px] text-slate-400">{e.version}</span>}
      </span>
      {e.new && e.old && (
        <span className="mt-0.5 text-xs text-slate-500">
          <Link href={e.new.href} className={cn(SMALL_LINK, 'font-semibold text-slate-700')}>
            {e.new.label}
          </Link>
          <span className="text-slate-300"> · </span>
          <span className="text-slate-400">was </span>
          <Link href={e.old.href} className={SMALL_LINK}>
            {e.old.label}
          </Link>
        </span>
      )}
      <Byline e={e} />
      {e.text && <p className="mt-0.5 text-xs/snug text-slate-500">{e.text}</p>}
      {e.audit && <Audit audit={e.audit} href={e.href} model={e.title} />}
      {e.top && <TopThree top={e.top} />}
      {!!e.variants?.length && <Variants variants={e.variants} />}
      {!!e.results?.length && <Results results={e.results} />}
    </div>
  );
}

const renderEntry = lined((e: SiteFeedEntry) => <SiteFeedRow entry={e} />, { even: true, spaced: true });

/** The home page's Latest Updates: models audited, new evaluations and versions, new methods and
 * variants, and new leaders of method evaluations, newest first (no dates for now), in a white
 * rounded box. More load from `/api/site-feed` as the reader scrolls. */
export function HomeUpdates({ first, className }: { first: FeedPage<SiteFeedEntry>; className?: string }) {
  return (
    <InfiniteFeed
      title="Latest Updates"
      inset
      bare
      chain
      wheelFrom="right"
      insetHead={<h2 className="flex h-7 items-center text-[13px] font-semibold text-slate-600">Latest Updates</h2>}
      headClassName={cn(HOME_HEAD, 'bg-slate-100 px-4 sm:px-5')}
      boxClassName="rounded-lg bg-white"
      first={first}
      endpoint="/api/site-feed"
      empty="No updates yet."
      renderEntry={renderEntry}
      className={className}
    />
  );
}
