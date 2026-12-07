'use client';

import { MenuEvals } from '@/components/nav/menu-evals';
import { MENU_MAX_HEIGHT, NavMenu } from '@/components/nav/nav-menu';
import type { NavEvals } from '@/lib/server/nav-evals';
import { BookCheck } from 'lucide-react';

/** The width of each column, in px. */
const COLUMN_WIDTH = 360;

/** The navbar's Evaluations menu: the model evals with their worst and best models, as on the
 * Models page, and the method evals with their best 3, as on the Methods page. */
export function EvalsMenu({ active }: { active: boolean }) {
  return (
    <NavMenu<NavEvals>
      label="Evaluations"
      icon={BookCheck}
      href="/evaluations"
      active={active}
      api="/api/nav-evals"
      noun="evaluations"
      width={2 * COLUMN_WIDTH}
      maxHeight={MENU_MAX_HEIGHT}
      inlineFilter
      body={EvalsBody}
    />
  );
}

function EvalsBody({ data, onPick }: { data: NavEvals; onPick: () => void }) {
  // The browser can keep a response from before a deploy, in an older form, for a short time.
  const models = data.models ?? { evals: [], evalCount: 0 };
  const modelEvals = (models.evals ?? [])
    .filter((e) => Array.isArray(e.worst))
    .sort((a, b) => a.label.localeCompare(b.label));
  const methodEvals = (data.methods?.evals ?? []).filter((e) => Array.isArray(e.worst) && Array.isArray(e.best));
  return (
    <div
      className="grid divide-x-4 divide-slate-100"
      style={{ gridTemplateColumns: `${COLUMN_WIDTH}px minmax(0, 1fr)` }}
    >
      <MenuEvals
        title="Model Evaluations"
        evals={modelEvals}
        count={models.evalTotal || undefined}
        more={(models.evalCount ?? 0) - (models.evals?.length ?? 0)}
        href="/models"
        onPick={onPick}
      />
      <MenuEvals
        title="Method Evaluations"
        evals={methodEvals}
        count={data.methods?.evalTotal || undefined}
        href="/methods"
        onPick={onPick}
        podium
      />
    </div>
  );
}
