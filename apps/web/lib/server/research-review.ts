import { prisma } from '@/lib/db';
import { IS_WORKERS } from '@/lib/platform';
import { productionDatabase, sameDatabase } from '@/lib/server/neon';
import { orderedRecord, type Change, type Draft } from '@/scripts/research-draft';

// Local admin only: the review of the research watch's drafts. The page runs the commands of
// scripts/watch.ts (approve writes the seed file and imports it into this database), and the seed
// import of the research and commitments into production.

export type ReviewChange = Change & {
  /** The change as JSON for the edit box, with the keys in the seed order. */
  json: string;
};

export type ReviewItem = {
  id: string;
  kind: string;
  org: string | null;
  title: string;
  url: string | null;
  note: string | null;
  triage: { decision: string; kind: number | null; reason: string; update?: string | null } | null;
  draft: (Omit<Draft, 'changes'> & { changes: ReviewChange[] }) | null;
  createdAt: string;
};

export type ScriptResult = { ok: boolean; output: string };

/** Why the review cannot run here, or null. */
export async function researchReviewOff(): Promise<string | null> {
  if (IS_WORKERS) return 'The research review runs only on a local server.';
  const url = process.env.DATABASE_URL;
  if (!url) return 'DATABASE_URL is not set.';
  if (!process.env.NEON_API_KEY || !process.env.NEON_PROJECT_ID)
    return 'Set NEON_API_KEY and NEON_PROJECT_ID in .env.local.';
  if (sameDatabase(url, (await productionDatabase()).url))
    return 'This server uses the production database. Approve on a dev server.';
  return null;
}

const asChange = ({ type, org, incident, commitment, summary, record }: Change) => ({
  type,
  org,
  ...(incident && { incident }),
  ...(commitment && { commitment }),
  ...(summary && { summary }),
  record: orderedRecord({ type, record }),
});

/** The open incident and commitment items, oldest first. */
export async function reviewItems(): Promise<ReviewItem[]> {
  const rows = await prisma.watchItem.findMany({
    where: { status: 'new', kind: { in: ['incident', 'commitment'] } },
    orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }],
  });
  return rows.map((r) => {
    const draft = r.draft as Draft | null;
    return {
      id: r.id,
      kind: r.kind,
      org: r.org,
      title: r.title,
      url: r.url,
      note: r.note,
      triage: r.triage as ReviewItem['triage'],
      draft: draft && {
        ...draft,
        changes: draft.changes.map((c) => ({ ...c, json: JSON.stringify(asChange(c), null, 2) })),
      },
      createdAt: r.createdAt.toISOString(),
    };
  });
}

const SECRET = /postgres(ql)?:\/\/|npg_|sk-[A-Za-z0-9_-]{20,}/;

/** Runs `node scripts/with-env.mjs <args>` in apps/web, and returns its output without secrets. */
async function run(args: string[], input?: string): Promise<ScriptResult> {
  const { spawn } = await import('node:child_process');
  const cwd = process.cwd();
  return new Promise((resolve) => {
    const child = spawn('node', ['scripts/with-env.mjs', ...args], {
      cwd,
      env: { ...process.env, PATH: `${cwd}/node_modules/.bin:${process.env.PATH ?? ''}` },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.stdin.end(input ?? '');
    child.on('error', (e) => resolve({ ok: false, output: e.message }));
    child.on('close', (code) =>
      resolve({
        ok: code === 0,
        output: out
          .split('\n')
          .filter((l) => !SECRET.test(l))
          .join('\n')
          .trim(),
      }),
    );
  });
}

/** A command of scripts/watch.ts, with --apply. */
export const watchCommand = (args: string[], input?: string) =>
  run(['tsx', 'scripts/watch.ts', ...args, '--apply'], input);

const IMPORT = ['tsx', 'scripts/import-seed.ts', '--only', 'research,commitments'];
/** The lines of the seed import's plan: counts, examples, deletes and problems. */
const PLAN_LINE = /^(Org |Commitments|Research files|Commitment files|  [+~?!] |  to delete)/;

export type ProdPlan = ScriptResult & { lines: string[]; changes: number };

function planOf(r: ScriptResult): ProdPlan {
  const lines = r.output.split('\n').filter((l) => PLAN_LINE.test(l));
  let changes = 0;
  for (const l of lines) {
    const m = /: (\d+) to create, (\d+) to update/.exec(l);
    if (m) changes += Number(m[1]) + Number(m[2]);
    const d = /^\s+to delete: (.*)$/.exec(l);
    if (d) for (const n of d[1].match(/\d+/g) ?? []) changes += Number(n);
  }
  return { ...r, lines, changes };
}

/** What the seed import would change in production's research and commitments (read-only). */
export async function researchProdPlan(): Promise<ProdPlan> {
  return planOf(await run(['node', 'scripts/with-prod.mjs', ...IMPORT]));
}

/** Imports the research and commitment seed files into production. */
export async function pushResearchToProd(): Promise<ProdPlan> {
  return planOf(await run(['node', 'scripts/with-prod.mjs', '--write', ...IMPORT, '--apply']));
}
