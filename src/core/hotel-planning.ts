import type { Progress, SavedTrip, Settings, TripDraft } from './types';
import type { Overview } from './overview-parser';
import type { RunPersistence } from './planning-run';
import type { ApiSession } from './api-session';
import type { BudgetController } from './budget';
import type { ResearchSession } from './research';
import { decideHotel } from './hotel-decision';
import { hotelDecisionTrip, hotelDecisionInputKey } from './hotel-facts';
import { hotelCandidates, hotelPropertyName } from './hotels';
import { hotelOperatingNotice } from './hotel-operation';
import { applyHotelPriceUpdate, retainAdoptedHotelPrices, withholdDisputedHotelPrices } from './hotel-quotes';
import { validStayDates } from './dates';
import { sameStayCity, stayScopeContains, staySegmentKey, markHotelPriceAdopted, normalizeSegmentSelections } from './lodging';
import { resultWork } from './planning-tasks';
import { completeHotelCandidatePool } from './hotel-candidate-pool';

// Run only before a new overview is priced. An existing reservation or an
// explicit change of property must never be rewritten as a continuous stay.
export function combineContinuousStay(plan: Overview, draft: TripDraft) {
  const parts = plan.stay.segments;
  if (!parts || parts.length < 2 || plan.hotelDecision || plan.hotelDecisions?.length) return false;
  const request = [draft.hotel, draft.description, draft.notes].join('\n');
  if (/已订|已预订|已定住宿|自理|分开住|分段住|分别住|换(?:一家|个)?(?:住处|酒店|民宿|宾馆|住宿|片区)|搬酒店|不同(?:酒店|民宿|住宿)|前.{0,5}晚住|第.{1,4}晚住/.test(request)) return false;
  const ordered = [...parts].sort((a,b) => a.checkIn.localeCompare(b.checkIn));
  const first = ordered[0], last = ordered[ordered.length - 1];
  if (!first.city || first.checkIn < draft.startDate || last.checkOut > draft.endDate ||
      ordered.some((s,i) => !validStayDates(s.checkIn,s.checkOut) || !sameStayCity(s.city,first.city)
        || (i > 0 && ordered[i-1].checkOut !== s.checkIn))) return false;
  const nights = plan.nightAssignments || [];
  if (nights.some(n => n.date >= first.checkIn && n.date < last.checkOut &&
      (n.kind !== 'hotel' || (n.city && !sameStayCity(n.city,first.city))))) return false;

  const sameChoice = first.bookingId && ordered.every(s => s.bookingId === first.bookingId &&
    s.optionIndex === first.optionIndex && !s.selectionPending);
  const joined = sameChoice ? {...first,checkOut:last.checkOut} :
    {city:first.city,checkIn:first.checkIn,checkOut:last.checkOut,selectionPending:true as const};
  plan.stay.segments = [joined];
  for (const night of nights) {
    if (night.kind !== 'hotel' || night.date < first.checkIn || night.date >= last.checkOut) continue;
    if (sameChoice) night.bookingId = first.bookingId;
    else delete night.bookingId;
  }
  normalizeSegmentSelections(plan);
  return true;
}

/** Divide the currently available review work fairly; unused calls flow to later stays. */
export function hotelReviewKeepModels(remaining: number, coreCalls: number, pendingStays: number): number {
  if (!Number.isFinite(remaining)) return coreCalls;
  const available = Math.max(0, remaining - coreCalls);
  const share = Math.ceil(available / Math.max(1, pendingStays));
  return coreCalls + available - share;
}

/** Keep a new unsaved proposal open when an available stay could not be selected. */
export function deferUnavailableStay(trip: SavedTrip, budget: BudgetController, segmentKey?: string) {
  const { plan } = trip;
  const segment = plan.stay.segments?.find(value => staySegmentKey(value) === segmentKey);
  const candidate = hotelCandidates(trip, segmentKey).find(value => value.selected);
  if (!candidate || plan.stay.segments?.length && !segment || trip.bookedIds.includes(candidate.booking.id) ||
      trip.bookingPayments?.some(payment => payment.bookingId === candidate.booking.id)) return;
  const notice = hotelOperatingNotice(trip, candidate);
  if (!notice) return;
  if (segment) {
    segment.selectionPending = true;
    delete segment.bookingId;
    delete segment.optionIndex;
    normalizeSegmentSelections(plan, { segments: [segment], bookings: new Set([candidate.booking.id]) });
  } else candidate.booking.options[candidate.optionIndex].selected = false;
  for (const night of plan.nightAssignments || []) {
    if (night.kind === 'hotel' && night.bookingId === candidate.booking.id && (!segment || segment.checkIn <= night.date && night.date < segment.checkOut)) delete night.bookingId;
  }
  for (const day of plan.days) for (const item of day.items) {
    if (item.category !== 'hotel' || item.bookingId !== candidate.booking.id && item.location !== hotelPropertyName(candidate) ||
        segment && !stayScopeContains([segment], day.date, item.title)) continue;
    const purpose = item.title.split(' · ')[0];
    item.title = /退房|离店|行李/.test(purpose) ? purpose : '住宿待选';
    item.location = '住宿地点待定';
    item.description = notice.issue;
    item.cost = null;
    delete item.bookingId;
    delete item.optionIndex;
    delete item.costId;
    delete item.costIncludedAt;
  }
  budget.deferLodging(plan);
  return `${hotelPropertyName(candidate)}：${notice.issue}，住宿待选。`;
}

/** Fair bounded review of every actual stay, sharing evidence and one allowance. */
export async function reviewStaySegments(options: {
  draft: TripDraft; choices: Overview; previous?: SavedTrip; settings: Settings; signal: AbortSignal;
  research: ResearchSession; budget: BudgetController; session?: ApiSession; runtime?: RunPersistence;
  dates: string[]; progress: (progress: Progress) => void; save: () => Promise<void>;
}) {
  const { draft, choices, previous, settings, signal, research, budget, session, runtime, dates, progress } = options;
  if(!previous){
    const pool=hotelDecisionTrip(draft,choices,research.sources,previous);
    completeHotelCandidatePool(pool);choices.bookings=pool.plan.bookings;
  }
  const scopes = choices.stay.segments?.length ? choices.stay.segments.map(staySegmentKey) : [undefined];
  const warnings: string[] = [], reasons: string[] = [];
  let geography: Pick<SavedTrip, 'placeLookups' | 'directions'> = {};
  for (const [index, segmentKey] of scopes.entries()) {
    signal.throwIfAborted(); choices.budgetStrategy = structuredClone(budget.strategy);
    const key = segmentKey || 'legacy', coreCalls = resultWork(dates, runtime?.run.days?.map(day => day.date) || [], true, !!previous).length;
    const remaining = session?.availableModels() ?? Infinity;
    const keepModels = hotelReviewKeepModels(remaining, coreCalls, scopes.length - index);
    const reviewTrip = hotelDecisionTrip(draft, choices, research.sources, previous);
    reviewTrip.placeLookups = { ...reviewTrip.placeLookups, ...geography.placeLookups }; reviewTrip.directions = { ...reviewTrip.directions, ...geography.directions };
    const before = structuredClone(reviewTrip);
    progress({ text: `比较第${index + 1}/${scopes.length}段住宿`, detail: segmentKey || '核查当前酒店候选', phase: 'checking' });
    const reviewed = await decideHotel(reviewTrip, settings, signal, research, session, {
      segmentKey, keepModels,
      resume: runtime?.run.hotelReviews?.[key] || (runtime?.run.hotelReview?.segmentKey === segmentKey ? runtime?.run.hotelReview : undefined),
      onProgress: detail => progress({ text: `比较第${index + 1}/${scopes.length}段住宿`, detail, phase: 'checking' }),
      onEvent: event => progress({ text: '酒店综合比较', event, sources: research.sources, phase: 'checking' }),
      checkpoint: async value => { if (runtime) { runtime.run.hotelReviews = { ...runtime.run.hotelReviews, [key]: value }; await options.save(); } },
    });
    reviewTrip.sources = research.sources;
    for (const update of reviewed.priceUpdates) applyHotelPriceUpdate(reviewTrip, update);
    if (reviewed.decision.status === 'insufficient') retainAdoptedHotelPrices(before, reviewTrip);
    const withheld = withholdDisputedHotelPrices(reviewTrip.plan, research.sources, draft, reviewTrip.bookedIds);
    choices.bookings = reviewTrip.plan.bookings;
    if (withheld) budget.chooseLodging(choices, reviewTrip.bookedIds);
    geography = { placeLookups: { ...geography.placeLookups, ...reviewed.geography.placeLookups }, directions: { ...geography.directions, ...reviewed.geography.directions } };
    const chosen = hotelCandidates(reviewTrip, segmentKey).find(candidate => candidate.key === reviewed.decision.selectedKey);
    if (chosen && reviewed.decision.status !== 'insufficient') {
      const booking = choices.bookings.find(booking => booking.id === chosen.booking.id)!;
      budget.applyLodging(choices, booking, booking.options[chosen.optionIndex], false, segmentKey);
      markHotelPriceAdopted(choices, draft, booking, chosen.optionIndex, segmentKey);
      reasons.push(`${segmentKey ? segmentKey + '：' : ''}${reviewed.decision.reason}`);
    }
    const proposed = hotelDecisionTrip(draft, choices, research.sources, previous);
    const notice = previous ? undefined : deferUnavailableStay(proposed, budget, segmentKey);
    if (notice) { choices.stay = proposed.plan.stay; choices.budget = proposed.plan.budget; }
    if (notice) warnings.push(notice);
    budget.normalizeCosts(choices); budget.reconcile(choices);
    const decision = { ...reviewed.decision, inputKey: hotelDecisionInputKey(hotelDecisionTrip(draft, choices, research.sources, previous), segmentKey) };
    if (notice) {
      decision.status = 'insufficient';
      delete decision.selectedKey;
      decision.reason = notice;
      decision.gaps = [...new Set([notice, ...decision.gaps])].slice(0, 80);
    }
    choices.hotelDecision = decision;
    if (segmentKey) choices.hotelDecisions = [...(choices.hotelDecisions || []).filter(record => record.segmentKey !== segmentKey), decision];
    if (decision.status !== 'recommended') warnings.push(`${segmentKey || '当前住宿'}综合比较${decision.status === 'insufficient' ? '尚未完成' : '为暂定推荐'}：${decision.reason}`);
  }
  if (reasons.length) choices.stay.reason = reasons.join('\n').slice(0, 10000);
  return { geography, warnings };
}
