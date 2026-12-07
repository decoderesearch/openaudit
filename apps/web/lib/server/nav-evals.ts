import { navMethods, type NavMethods } from '@/lib/server/nav-methods';
import { navModels, type NavModels } from '@/lib/server/nav-models';

/** The navbar's Evaluations menu: the model evals of the Models menu's data and the method evals
 * of the Methods menu's data. Both reads are cached, so this adds no query. */
export type NavEvals = {
  models: Pick<NavModels, 'evals' | 'evalCount' | 'evalTotal'>;
  methods: Pick<NavMethods, 'evals' | 'evalTotal'>;
};

export async function navEvals(): Promise<NavEvals> {
  const [models, methods] = await Promise.all([navModels(), navMethods()]);
  return {
    models: { evals: models.evals, evalCount: models.evalCount, evalTotal: models.evalTotal },
    methods: { evals: methods.evals, evalTotal: methods.evalTotal },
  };
}
