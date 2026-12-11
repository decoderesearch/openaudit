import Link from '@/components/link';
import { MEDALS } from '@/lib/methods';
import type { FeedTop } from '@/lib/server/site-events';
import { cn } from '@/lib/utils';

const ITEM_LINK = 'relative z-10 font-medium hover:text-sky-800 hover:underline';

/** A methods eval's top 3 on one metric: a small table that starts a tenth of the row from the
 * left, at least half the row wide and at most the rest of it, with the metric's name at its right.
 * Its columns: a medal, the variant (cut to fit), its score and its change from the version before
 * (emerald when better, rose when worse). A grid, so that a long name shrinks and the table never
 * scrolls sideways. `plain`: the variants as text, not links (as in a menu item, which is a link
 * itself). */
export function TopThree({
  top,
  plain = false,
  tight = false,
  className,
}: {
  top: FeedTop;
  plain?: boolean;
  /** Smaller text and rows, as the feed's tables. */
  tight?: boolean;
  className?: string;
}) {
  const changes = top.rows.some((r) => r.change);
  const num = 'px-1.5 text-center font-mono text-[11px]';
  return (
    <div
      className={cn(
        'mt-2.5 ml-[10%] w-max max-w-[90%] min-w-1/2 text-xs/snug text-slate-600',
        tight && 'text-[11px]/snug',
        className,
      )}
    >
      <div className="mb-1 text-right text-[10px] text-slate-500">{top.metric}</div>
      <div
        role="table"
        aria-label="Top 3"
        className={cn(
          'grid items-baseline gap-y-0.5',
          // Each cell 2px above and below, as the rows of the feed's runs table.
          tight && 'gap-y-0 *:*:py-[2px]',
          changes ? 'grid-cols-[auto_minmax(0,1fr)_auto_auto]' : 'grid-cols-[auto_minmax(0,1fr)_auto]',
        )}
      >
        {top.rows.map((r, i) => (
          <div role="row" key={r.href} className="contents">
            <span role="cell" className="pr-1">
              {MEDALS[i]}
            </span>
            <span role="cell" className="min-w-0 pr-3">
              {plain ? (
                <span className="block truncate font-medium" title={r.label}>
                  {r.label}
                </span>
              ) : (
                <Link data-own-link href={r.href} className={cn(ITEM_LINK, 'block truncate')} title={r.label}>
                  {r.label}
                </Link>
              )}
            </span>
            <span role="cell" className={cn(num, 'text-slate-400')}>
              {r.score}
            </span>
            {changes && (
              <span
                role="cell"
                className={cn(
                  num,
                  r.better == null ? 'text-slate-400' : r.better ? 'text-emerald-700' : 'text-rose-700',
                )}
              >
                {r.change}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
