import { applyHotelPriceUpdate, retainAdoptedHotelPrices, type HotelPriceUpdate } from './hotel-quotes';
import type { SavedTrip } from './types';
import type { HotelDecision } from './hotel-decision-schema';
import { hotelCandidates, selectHotelCandidate } from './hotels';
import { hotelDecisionInputKey } from './hotel-facts';
import { mergeEvidenceSources } from './evidence-sources';
import { BudgetController } from './budget';
import { revalidateTrip } from './trip-validation';
import { hotelSegments } from './lodging';

/** Commit the bounded hotel review without regenerating unrelated daily plans. */
export function commitHotelReview(trip: SavedTrip, decision: HotelDecision, sources: SavedTrip['sources'], geography: Pick<SavedTrip, 'placeLookups' | 'directions'>, expectedUpdatedAt: string, priceUpdates: HotelPriceUpdate[] = []): SavedTrip {
  if (trip.updatedAt !== expectedUpdatedAt) throw new Error('行程在比较期间发生了变化，本次推荐未覆盖你的新修改；已有资料和调用记录保留。');
  let next = structuredClone(trip); next.sources = mergeEvidenceSources(next.sources, sources);
  priceUpdates.forEach(update => applyHotelPriceUpdate(next, update));
  if (decision.inputKey !== hotelDecisionInputKey(next, decision.segmentKey)) throw new Error('候选、费用或需求与本次比较不一致，未应用过时推荐。');
  const proposed = hotelCandidates(next).find(candidate => candidate.key === decision.selectedKey);
  if(decision.status !== 'insufficient' && (!proposed || !['recommended','provisional'].includes(decision.status))) throw new Error('酒店提案没有有效的当前候选，未应用本次比较。');
  if (proposed && decision.status !== 'insufficient') {
    next = selectHotelCandidate(next, proposed.booking.id, proposed.optionIndex, next.updatedAt, decision.segmentKey);
    const budget = new BudgetController(next.draft);
    if (next.plan.budgetStrategy) budget.strategy = structuredClone(next.plan.budgetStrategy);
    const booking = next.plan.bookings.find(booking => booking.id === proposed.booking.id)!;
    budget.applyLodging(next.plan, booking, booking.options[proposed.optionIndex], true, decision.segmentKey); budget.bindLodging(next.plan, next.plan.stay.segments?.length ? hotelSegments(next.plan, booking, decision.segmentKey) : undefined); budget.sync(next.plan);
  } else {
    // A failed review can retain candidate evidence, but not change adopted prices or their ledger.
    retainAdoptedHotelPrices(trip, next);
  }
  // An unsuccessful comparison is evidence, never authority to erase a valid selection or ledger.
  next.plan.hotelDecision = { ...structuredClone(decision), inputKey: hotelDecisionInputKey(next, decision.segmentKey) }; if (decision.status !== 'insufficient') next.plan.stay.reason = decision.reason;
  if (decision.segmentKey) next.plan.hotelDecisions = [...(next.plan.hotelDecisions || []).filter(record => record.segmentKey !== decision.segmentKey), next.plan.hotelDecision];
  next.placeLookups = { ...next.placeLookups, ...geography.placeLookups }; next.directions = { ...next.directions, ...geography.directions };
  next.updatedAt = new Date().toISOString();
  const validated = revalidateTrip(next);
  if(decision.status !== 'insufficient' && validated.plan.hotelDecision?.status === 'stale') throw new Error('酒店提案的引用或位置依据未通过提交检查，原行程保持不变。');
  return validated;
}
