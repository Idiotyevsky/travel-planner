import { z } from 'zod';
import { draftSchema, planSchema, type AdjustmentRequest, type SavedTrip, type TravelPlan, type TripDraft } from './types';
import { budgetCategory } from './budget';

export const adjustmentIntentSchema = z.object({
  operation: z.enum(['itinerary', 'hotel_evidence', 'booking_evidence']).optional(),
  instruction: z.string().min(1),
  requirements: draftSchema.omit({ spotResearch:true, travelResearch:true, description: true, notes: true, fixedCommitments: true, budgetHardLimit: true }).partial().default({}),
  acceptance: z.array(z.string()).min(1).max(8),
});
export type AdjustmentIntent = z.infer<typeof adjustmentIntentSchema>;
export const adjustmentAuditSchema = z.object({
  applied: z.boolean(), issues: z.array(z.string()).max(10),
});
export const adjustmentPatchSchema = z.object({
  title: planSchema.shape.title.optional(), summary: planSchema.shape.summary.optional(),
  days: planSchema.shape.days.optional(), budget: planSchema.shape.budget.optional(),
  bookings: planSchema.shape.bookings.optional(), stay: planSchema.shape.stay.optional(),
  nightAssignments: planSchema.shape.nightAssignments,
  tips: planSchema.shape.tips.optional(), budgetActions: planSchema.shape.budgetActions.optional(),
  removeBookingIds: z.array(z.string()).max(30).optional(),
});

export function adjustmentRequest(input?: string | AdjustmentRequest): AdjustmentRequest {
  return typeof input === 'string' ? { instruction: input } : input || { instruction: '优化行程' };
}

/** Merge only the affected records; unchanged dates/bookings/costs remain reviewable. */
export function applyAdjustmentPatch(plan: TravelPlan, patch: z.infer<typeof adjustmentPatchSchema>, bookedIds: string[]): TravelPlan {
  const next = structuredClone(plan);
  for (const day of patch.days || []) {
    const index = next.days.findIndex(item => item.date === day.date);
    if (index >= 0) next.days[index] = day;
  }
  const key = (category: string) => budgetCategory(category) || category;
  for (const row of patch.budget || []) {
    next.budget = next.budget.filter(item => key(item.category) !== key(row.category)); next.budget.push(row);
  }
  next.bookings = next.bookings.filter(item => !patch.removeBookingIds?.includes(item.id) || bookedIds.includes(item.id));
  for (const booking of patch.bookings || []) {
    if (bookedIds.includes(booking.id)) continue;
    const index = next.bookings.findIndex(item => item.id === booking.id);
    if (index < 0) next.bookings.push(booking); else next.bookings[index] = booking;
  }
  for (const field of ['title', 'summary', 'stay', 'nightAssignments', 'tips', 'budgetActions'] as const) {
    if (patch[field] !== undefined) Object.assign(next, { [field]: patch[field] });
  }
  return planSchema.parse(next);
}

export function adjustmentChanges(previous: SavedTrip, draft: TripDraft, plan: TravelPlan): string[] {
  const changes: string[] = [];
  if (previous.draft.endDate !== draft.endDate || previous.draft.endTime !== draft.endTime) changes.push(`最晚到家：${previous.draft.endDate} ${previous.draft.endTime} → ${draft.endDate} ${draft.endTime}`);
  if (previous.draft.startDate !== draft.startDate || previous.draft.startTime !== draft.startTime) changes.push(`最早出发：${previous.draft.startDate} ${previous.draft.startTime} → ${draft.startDate} ${draft.startTime}`);
  if ((previous.draft.hotelNightlyBudget ?? null) !== (draft.hotelNightlyBudget ?? null)) changes.push(`住宿预期预算：${previous.draft.hotelNightlyBudget == null ? '自动安排' : `¥${previous.draft.hotelNightlyBudget}/间/晚`} → ${draft.hotelNightlyBudget == null ? '自动安排' : `¥${draft.hotelNightlyBudget}/间/晚`}`);
  const selection = (booking: TravelPlan['bookings'][number]) => booking.options.filter(option => option.selected).map(option => `${option.name}（${option.price === null ? '待核价' : `¥${option.price}`}）`).join('、');
  for (const booking of plan.bookings) {
    const old = previous.plan.bookings.find(item => item.id === booking.id) || previous.plan.bookings.find(item => item.title === booking.title && item.category === booking.category);
    const after = selection(booking), before = old && selection(old);
    if (after && after !== before) changes.push(`${booking.title}：${before || '原候选'} → ${after}`);
  }
  const key = (category: string) => budgetCategory(category) || category;
  for (const row of plan.budget) {
    const old = previous.plan.budget.find(item => key(item.category) === key(row.category));
    if (old && old.amount !== row.amount) changes.push(`${row.category}：${old.amount === null ? '待核价' : `¥${old.amount}`} → ${row.amount === null ? '待核价' : `¥${row.amount}`}`);
  }
  const changedDates = plan.days.filter(day => JSON.stringify(day.items.map(({ sourceIds: _sourceIds, ...item }) => item)) !== JSON.stringify(previous.plan.days.find(old => old.date === day.date)?.items.map(({ sourceIds: _sourceIds, ...item }) => item))).map(day => day.date);
  if (changedDates.length) changes.push(`每日安排已更新：${changedDates.join('、')}`);
  return changes;
}

/** Text-only rewrites and new evidence IDs do not prove an adjustment happened. */
export function substantivePlanChanged(previous: SavedTrip, draft: TripDraft, plan: TravelPlan): boolean {
  const choices = (value: TravelPlan) => ({
    budget: value.budget.map(row => [budgetCategory(row.category) || row.category, row.amount, row.items?.map(item => [item.label, item.unitPrice, item.quantity])]).sort(),
    selected: value.bookings.flatMap(booking => booking.options.filter(option => option.selected).map(option => [booking.category, booking.title, option.name, option.price, option.priceBasis, option.extras])).sort(),
    days: value.days.map(day => [day.date, day.items.map(item => [item.start, item.end, item.title, item.category, item.location, item.transport, item.cost])]),
    nights: value.nightAssignments,
  });
  // Schema order and equivalent empty preferences must not look like an applied change.
  const { description: _description, notes: _notes, ...before } = draftSchema.parse({ ...previous.draft, hotelNightlyBudget: previous.draft.hotelNightlyBudget ?? null });
  const { description: _nextDescription, notes: _nextNotes, ...after } = draftSchema.parse({ ...draft, hotelNightlyBudget: draft.hotelNightlyBudget ?? null });
  return JSON.stringify(before) !== JSON.stringify(after) || JSON.stringify(choices(previous.plan)) !== JSON.stringify(choices(plan));
}
