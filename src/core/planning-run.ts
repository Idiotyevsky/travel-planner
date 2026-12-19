import type { AgentState } from './agent-harness';
import type { ApiRun } from './api-usage';
import type { AdjustmentRequest, BudgetStrategy, LocalScheduleEdit, ResearchEvent, SavedTrip, Source, TicketSelection, TransportSelection, TravelPlan, TripDraft } from './types';
import { adjustmentRequestSchema, budgetStrategySchema, draftSchema, localScheduleEditSchema, planSchema, ticketSelectionSchema, transportSelectionSchema } from './types';
import { agentStateSchema as harnessSchema, eventTailSchema } from './agent-state-schema';
import { placeInvestigationSchema, type PlaceInvestigation } from './place-investigation';
import { z } from 'zod';
import { savedTripSchema } from './storage';
import { apiRunSchema } from './api-usage';
import { adjustmentIntentSchema } from './adjustment';
import { bookingRuleProposalSchema } from './booking-rule-schema';
import { hotelPriceUpdateSchema, hotelPolicyUpdateSchema } from './hotel-quotes';
import { hotelCommuteSchema, hotelDecisionSchema, hotelFactSchema } from './hotel-decision-schema';
import { hotelProposalSchema } from './hotel-proposal';
import { confirmedPlanBaseSchema, planningStepsSchema, type ConfirmedPlanBase, type PlanningSteps } from './planning-steps';
import { projectVersionSchema, type PlanningSpec } from './trip-project';
import { auxiliaryOperationKeySchema, auxiliaryTaskSchema, type AuxiliaryTask } from './auxiliary-task-schema';
import { scopedTripChangeSchema, type ScopedTripChange } from './scoped-trip-change';
import { planningProviderResponsesSchema } from './planning-provider-responses';

/** A local checkpoint, never a provider credential store. Versioned independently of trips. */
const reviewStateSchema=z.object({
  comparisons:z.array(z.string().max(100)).max(2).optional(),
  mode:z.enum(['observe','local','assisted']).optional(),
  phase:z.enum(['after_map','dining_ready','after_dining']).optional(), checkpointHash:z.string().optional(),
  version:z.literal(1), attempts:z.array(z.string().max(1024)).max(6),
  elapsed:z.number().nonnegative().max(45000), expanded:z.number().nonnegative().max(5000),
  decisions:z.array(z.object({
    pass:z.enum(['after_map','after_dining']), key:z.string().max(100), action:z.string().max(30),
    dates:z.array(z.string()).max(14),before:z.number().nonnegative(),after:z.number().nonnegative()
  })).max(2)
});

export type PlanningRun = {
  reviewV2?: z.infer<typeof reviewStateSchema>;
  version: 1; id: string; revision: number; updatedAt: string;
  tripId?: string;
  specVersion?: number;
  confirmedBase?: ConfirmedPlanBase;
  reuseFromRunId?: string;
  mode?: 'hotel_review' | 'hotel_evidence' | 'booking_evidence' | 'auxiliary';
  auxiliary?: AuxiliaryTask;
  scopedSubmission?: ScopedTripChange;
  scopedOperationKey?: string;
  status: 'running' | 'interrupted' | 'completed' | 'discarded';
  draft: TripDraft; previous?: SavedTrip; input?: string | AdjustmentRequest;
  localSchedule?: LocalScheduleEdit;
  transportSelection?: TransportSelection;
  ticketSelection?: TicketSelection;
  adjustment?: { request: AdjustmentRequest; intent: { instruction: string; requirements: Partial<TripDraft>; acceptance: string[]; operation?: 'itinerary' | 'hotel_evidence' | 'booking_evidence' }; draft: TripDraft };
  research?: { sources: Source[]; events: ResearchEvent[]; warnings: string[]; topics: [string, 'hotel' | 'ticket' | 'transport' | 'general'][]; count: number; budget: BudgetStrategy; seeded: boolean; done: boolean; notes: string; harness?: AgentState; completedCalls?: Record<string, unknown> };
  overviewStatus?: 'ready' | 'failed';
  steps?: PlanningSteps;
  overview?: Omit<TravelPlan, 'days'>; plan?: TravelPlan; days?: TravelPlan['days']; rawParts?: string[]; warnings?: string[];
  apiRun?: ApiRun;
  providerResponses?: z.infer<typeof planningProviderResponsesSchema>;
  result?: SavedTrip;
  resultPhase?: 'mapping' | 'checked';
  placeInvestigation?: PlaceInvestigation;
  placeInvestigationSaved?: boolean;
  dispatchOwner?: string;
  submission?: { commandId: string; baseUpdatedAt: string | null; review?: 'pending' | 'approved' };
  savedResultUpdatedAt?: string;
  hotelEvidence?: { state?: AgentState; attemptedUrls?: string[]; proposal?: { updates: import('./hotel-quotes').HotelPriceUpdate[]; policies?: import('./hotel-quotes').HotelPolicyUpdate[]; gaps: string[] } };
  hotelReview?: import('./hotel-decision').HotelReviewCheckpoint;
  hotelReviewSegment?: string;
  hotelReviews?: Record<string, import('./hotel-decision').HotelReviewCheckpoint>;
  bookingRules?: { state?: AgentState; proposal?: import('zod').z.infer<typeof bookingRuleProposalSchema>; attemptedUrls?: string[]; urls?: [string, string[]][] }; 
};

export type RunPersistence = { run: PlanningRun; save: (run: PlanningRun, expectedRevision: number | null) => Promise<void>; reuse?: PlanningRun; hostReceipts?: import('./provider-recovery').ProviderRecovery[]; hostAdmission?: import('./provider-dispatch').HostAdmission };
export const CHECKPOINT_CONFLICT = '任务已由其他窗口更新或已移除，请重新打开后继续。';
const hotelReviewCheckpointSchema = z.object({ segmentKey: z.string().optional(), inputKey: z.string().max(200000), baseInputKey: z.string().max(200000).optional(), state: harnessSchema.optional(), facts: z.array(hotelFactSchema).max(500), commutes: z.array(hotelCommuteSchema).max(40), result: hotelDecisionSchema.optional(), pendingProposal: hotelProposalSchema.optional(), geography: z.object({ placeLookups: savedTripSchema.shape.placeLookups, directions: savedTripSchema.shape.directions }), sources: savedTripSchema.shape.sources, serviceKeys: z.array(z.string()).max(60), priceUpdates: z.array(hotelPriceUpdateSchema).max(64).optional() });
export const planningRunSchema = z.object({
  reviewV2:reviewStateSchema.optional(),
  version: z.literal(1), id: z.string().min(1).max(100), revision: z.number().int().nonnegative(), updatedAt: z.string().datetime(), status: z.enum(['running', 'interrupted', 'completed', 'discarded']),
  tripId: z.string().min(1).optional(),
  specVersion: projectVersionSchema.optional(),
  confirmedBase: confirmedPlanBaseSchema.optional(),
  reuseFromRunId: z.string().min(1).max(100).optional(),
  mode: z.enum(['hotel_review', 'hotel_evidence', 'booking_evidence', 'auxiliary']).optional(),
  auxiliary: auxiliaryTaskSchema.optional(), scopedSubmission: scopedTripChangeSchema.optional(), scopedOperationKey: auxiliaryOperationKeySchema.optional(),
  draft: draftSchema, previous: savedTripSchema.optional(), input: z.union([z.string(), adjustmentRequestSchema]).optional(),
  localSchedule: localScheduleEditSchema.optional(),
  transportSelection: transportSelectionSchema.optional(),
  ticketSelection: ticketSelectionSchema.optional(),
  adjustment: z.object({ request: adjustmentRequestSchema, intent: adjustmentIntentSchema, draft: draftSchema }).optional(),
  research: z.object({ sources: savedTripSchema.shape.sources, events: eventTailSchema, warnings: z.array(z.string()), topics: z.array(z.tuple([z.string(), z.enum(['hotel', 'ticket', 'transport', 'general'])])), count: z.number().int().nonnegative(), budget: budgetStrategySchema, seeded: z.boolean(), done: z.boolean(), notes: z.string(), harness: harnessSchema.optional(), completedCalls: z.record(z.unknown()).optional() }).optional(),
  overviewStatus: z.enum(['ready','failed']).optional(),
  steps: planningStepsSchema.optional(),
  resultPhase: z.enum(['mapping', 'checked']).optional(),
  placeInvestigation: placeInvestigationSchema.optional(),
  placeInvestigationSaved: z.boolean().optional(),
  dispatchOwner: z.string().uuid().optional(),
  overview: planSchema.omit({ days: true }).optional(), plan: planSchema.optional(), days: z.array(planSchema.shape.days.element).max(14).optional(), rawParts: z.array(z.string()).optional(), warnings: z.array(z.string()).optional(), apiRun: apiRunSchema.optional(), result: savedTripSchema.optional(),
  providerResponses: planningProviderResponsesSchema.optional(),
  submission: z.object({ commandId: z.string().min(1).max(100), baseUpdatedAt: z.string().datetime().nullable(), review: z.enum(['pending', 'approved']).optional() }).optional(),
  savedResultUpdatedAt: z.string().datetime().optional(),
  bookingRules: z.object({ state: harnessSchema.optional(), proposal: bookingRuleProposalSchema.optional(), attemptedUrls: z.array(z.string()).max(60).optional(), urls: z.array(z.tuple([z.string(), z.array(z.string())])).optional() }).optional(),
  hotelEvidence: z.object({ state: harnessSchema.optional(), attemptedUrls: z.array(z.string()).max(60).optional(), proposal: z.object({ updates: z.array(hotelPriceUpdateSchema).max(64), policies: z.array(hotelPolicyUpdateSchema).max(64).optional(), gaps: z.array(z.string()).max(40) }).optional() }).optional(),
  hotelReview: hotelReviewCheckpointSchema.optional(),
  hotelReviewSegment: z.string().max(200).optional(),
  hotelReviews: z.record(hotelReviewCheckpointSchema).optional(),
});
export function newPlanningRun(draft: TripDraft, id: string, previous?: SavedTrip, input?: string | AdjustmentRequest, spec?: PlanningSpec): PlanningRun {
  if (spec && previous && spec.tripId !== previous.id) throw new Error('规划任务与旅行需求不属于同一段旅行。');
  return { version: 1, id, tripId: spec?.tripId ?? previous?.id ?? crypto.randomUUID(), specVersion: spec?.specVersion, revision: 0, updatedAt: new Date().toISOString(), status: 'running', draft: structuredClone(draft), previous: previous && structuredClone(previous), input };
}
type CheckpointAttempt = { snapshot: PlanningRun; expected: number | null };
const checkpoints = new WeakMap<PlanningRun, { queue: Promise<void>; attempt?: CheckpointAttempt }>();

export async function checkpointRun(context?: RunPersistence) {
  if (!context) return;
  const { run, save } = context;
  const snapshot = structuredClone(run);
  const state = checkpoints.get(run) ?? { queue: Promise.resolve() };
  checkpoints.set(run, state);
  const task = state.queue.then(async () => {
    const persist = async (attempt: CheckpointAttempt) => {
      state.attempt = attempt;
      await save(attempt.snapshot, attempt.expected);
      run.revision = attempt.snapshot.revision;
      run.updatedAt = attempt.snapshot.updatedAt;
      delete state.attempt;
    };
    if (state.attempt) {
      // Recover a lost acknowledgement with precisely the same attempted write.
      const previous = state.attempt;
      await persist(previous);
      snapshot.revision = previous.snapshot.revision;
      snapshot.updatedAt = previous.snapshot.updatedAt;
      if (JSON.stringify(snapshot) === JSON.stringify(previous.snapshot)) return;
    }
    const expected = run.revision || null;
    snapshot.revision = (expected ?? 0) + 1;
    snapshot.updatedAt = new Date().toISOString();
    await persist({ snapshot, expected });
  });
  state.queue = task.catch(() => {});
  await task;
}
