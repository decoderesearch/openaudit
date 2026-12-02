'use server';

import {
  pushResearchToProd,
  researchProdPlan,
  researchReviewOff,
  reviewItems,
  watchCommand,
  type ProdPlan,
  type ReviewItem,
  type ScriptResult,
} from '@/lib/server/research-review';
import { getViewer, isAdmin } from '@/lib/server/viewer';

export type ReviewResult = (ScriptResult & { items: ReviewItem[] }) | { ok: false; output: string; items?: undefined };
export type PlanResult = ProdPlan | { ok: false; output: string; lines?: undefined; changes?: undefined };

const ID = /^[0-9a-f-]{36}$/;

async function off(): Promise<string | null> {
  if (!isAdmin(await getViewer())) return 'Only admins can do this.';
  try {
    return await researchReviewOff();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Runs a watch command on one item, then reads the open items again. */
async function onItem(id: string, args: string[], input?: string): Promise<ReviewResult> {
  const why = await off();
  if (why) return { ok: false, output: why };
  if (!ID.test(id)) return { ok: false, output: 'Bad item id.' };
  const r = await watchCommand([args[0], id, ...args.slice(1)], input);
  return { ...r, items: await reviewItems() };
}

const changeArgs = (n: number | null) => (n === null ? [] : ['--change', String(Math.trunc(n))]);

/** Admins only, on a local server: writes the change into its seed file and imports it into dev. */
export async function approveChangeAction(id: string, n: number): Promise<ReviewResult> {
  return onItem(id, ['approve', ...changeArgs(n)]);
}

/** Admins only: closes one change, or each open change of the item when `n` is null. */
export async function rejectChangeAction(id: string, n: number | null, reason: string): Promise<ReviewResult> {
  if (!reason.trim()) return { ok: false, output: 'Give a reason.' };
  return onItem(id, ['reject', ...changeArgs(n), '--reason', reason.trim()]);
}

/** Admins only: replaces change `n` with the JSON, or adds it when `n` is null. */
export async function editChangeAction(id: string, n: number | null, json: string): Promise<ReviewResult> {
  try {
    JSON.parse(json);
  } catch (e) {
    return { ok: false, output: `Not valid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  return onItem(id, ['edit', ...changeArgs(n), '--file', '-'], json);
}

/** Admins only: asks the drafter models for the item's changes. */
export async function draftItemAction(id: string): Promise<ReviewResult> {
  return onItem(id, ['draft']);
}

/** Admins only: what the push would change in production. It writes nothing. */
export async function researchPlanAction(): Promise<PlanResult> {
  const why = await off();
  if (why) return { ok: false, output: why };
  return researchProdPlan();
}

/** Admins only: imports the research and commitment seed files into production. */
export async function pushResearchAction(): Promise<PlanResult> {
  const why = await off();
  if (why) return { ok: false, output: why };
  return pushResearchToProd();
}
