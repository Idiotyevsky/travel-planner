import { z } from 'zod';
import { planningWorkRemaining, restoredPlanningDays } from './planning-context';
import type { PlanningRun } from './planning-run';
import { draftSchema } from './types';

export const planningRunSummarySchema = z.object({
  id: z.string(), revision: z.number().int().nonnegative(), tripId: z.string().nullish(),
  specVersion: z.number().int().positive().safe().nullish(),
  reusable: z.boolean().optional(), auxiliary: z.enum(['map', 'media', 'weather']).nullish(),
  status: z.enum(['running', 'interrupted']),
  draft: draftSchema.pick({ origin: true, destination: true, waypoints: true }),
  readSourceCount: z.number().int().nonnegative(), readyDayCount: z.number().int().nonnegative(),
  hasSubmission: z.boolean(), review: z.enum(['pending', 'approved']).nullish(), rejected: z.boolean(),
});

export type PlanningRunSummary = z.infer<typeof planningRunSummarySchema>;

export function planningRunSummary(run: PlanningRun): PlanningRunSummary | undefined {
  if (run.status === 'discarded') return;
  if (run.status === 'completed') {
    const remaining = planningWorkRemaining(run);
    if (!run.result || !(remaining.overview || remaining.dates.length)) return;
  }
  const { origin, destination, waypoints } = run.draft;
  return {
    id: run.id, revision: run.revision, tripId: run.tripId || run.previous?.id || run.result?.id || run.apiRun?.tripId,
    specVersion: run.specVersion,
    reusable: !!run.specVersion && !run.mode && !run.previous && !run.input && !run.adjustment && !run.savedResultUpdatedAt && Object.values(run.steps || {}).some(step => step?.status === 'passed' && (step.id === 'overview' || step.id.startsWith('date:'))),
    auxiliary: run.auxiliary?.kind,
    status: run.status === 'running' ? 'running' : 'interrupted', draft: { origin, destination, waypoints: (waypoints || []).slice(0, 40) },
    readSourceCount: run.research?.sources.filter(source => source.state === 'read').length || 0,
    readyDayCount: new Set(restoredPlanningDays(run).map(day => day.date)).size,
    hasSubmission: !!run.submission, review: run.submission?.review, rejected: run.result?.lastAdjustment?.disposition === 'rejected',
  };
}
