import { z } from 'zod';
import { draftSchema, type TripDraft } from './types';

const editableNumber = z.number().finite().min(-1_000_000_000).max(1_000_000_000);

// An editor must be able to save transient values while the user is typing.
export const editableTripDraftSchema = draftSchema.extend({
  travelers: editableNumber,
  roomCount: editableNumber.optional(),
  budget: editableNumber,
  hotelNightlyBudget: editableNumber.nullable().optional(),
});

export const projectIdSchema = z.string().min(1).max(1000);
export const projectVersionSchema = z.number().int().positive().safe();

export const tripProjectSchema = z.object({
  id: projectIdSchema,
  revision: projectVersionSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  draft: editableTripDraftSchema,
  confirmedSpecVersion: projectVersionSchema.nullable(),
  planSpecVersion: projectVersionSchema.nullable(),
  planRevision: z.number().int().nonnegative().safe().nullable(),
  hasDraftChanges: z.boolean(),
});

export const tripSpecVersionSchema = z.object({
  tripId: projectIdSchema,
  version: projectVersionSchema,
  createdAt: z.string().datetime(),
  draft: draftSchema,
});

export type TripProject = z.infer<typeof tripProjectSchema>;
export type TripSpecVersion = z.infer<typeof tripSpecVersionSchema>;
export type PlanningSpec = { tripId: string; specVersion: number };

export const staleSpecMessage = '旅行需求已确认了更新版本。这次任务的结果和资料仍可查看，请按当前需求开始规划。';

export function confirmedReplan(draft: TripDraft) {
  const instruction = '按我在旅行需求页确认的日期、路线、人数、预算与固定事项重新规划，保留已预订和已支付的项目。';
  const request = { operation: 'itinerary' as const, title: '按已确认的需求重新规划', instruction };
  return { request, intent: { operation: request.operation, instruction, requirements: {}, acceptance: ['行程的日期、路线、开销和已确认固定事项与当前旅行需求一致', '已经预订和支付的安排及费用完整保留'] }, draft: structuredClone(draft) };
}
