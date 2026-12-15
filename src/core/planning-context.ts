import type { PlanningRun } from './planning-run';
import type { SavedTrip, TravelPlan, TripDraft } from './types';
import { dateStepId } from './planning-steps';

export function usableDay(day: TravelPlan['days'][number]): boolean {
  return day.items.some(item => item.title.trim() && !/等待补充具体安排|当天行程待完善/.test(item.title) && item.transport !== '待规划');
}
export function missingPlanDays(plan: Pick<TravelPlan,'days'>, draft: Pick<TripDraft,'startDate'|'endDate'>): string[] {
  const missing: string[] = [];
  for (let time=Date.parse(draft.startDate), end=Date.parse(draft.endDate); time<=end && missing.length<15; time+=86400000) {
    const date=new Date(time).toISOString().slice(0,10);
    if (!plan.days.some(day=>day.date===date && usableDay(day))) missing.push(date);
  }
  return missing;
}

export const overviewPending = '方案总览待完善';
export const datesPending = '每日行程尚未完整生成，已保存调查成果，可继续编排缺失日期。';
export const pendingDate = (message: string) => /^(\d{4}-\d{2}-\d{2})安排待完善：/.exec(message)?.[1];

/** The previous plan can be shown for a failed date without counting that date as generated. */
export function restoredPlanningDays(run: PlanningRun | undefined, result = run?.result): TravelPlan['days'] {
  const plan = result?.plan ?? run?.plan;
  const pending = new Set([...(run?.warnings ?? []), ...(result?.checks.map(check => check.message) ?? [])].map(pendingDate));
  return (plan?.days ?? run?.days ?? []).filter(day => {
    const step = run?.steps?.[dateStepId(day.date)];
    return usableDay(day) && !pending.has(day.date) && (!step || step.status === 'passed');
  });
}

/** A readable fallback and an operation that only updates evidence have different completion rules. */
export function planningWorkRemaining(run: PlanningRun | undefined, result: SavedTrip | undefined = run?.result): { overview: boolean; dates: string[] } {
  const operation = result?.lastAdjustment?.operation ?? run?.adjustment?.intent.operation ?? (typeof run?.input === 'object' ? run.input.operation : undefined);
  if (run?.mode || operation === 'hotel_evidence' || operation === 'booking_evidence') return { overview: false, dates: [] };
  const overview = result?.plan ?? run?.plan ?? run?.overview;
  // Older builds sometimes promoted a fallback to ready after reusing it as the overview.
  const fallback = overview?.summary.startsWith('查询成果已保留。') && overview.summary.includes('可以先查看已打开的网页、购票与酒店线索，再继续完善行程。');
  const legacyFailure = !run?.overviewStatus && (run?.warnings?.some(message => message.startsWith(overviewPending)) || result?.checks.some(check => check.message.startsWith(overviewPending)));
  const draft = result?.draft ?? run?.adjustment?.draft ?? run?.draft;
  const overviewStep = run?.steps?.overview;
  return {
    overview: !overview || !!fallback || run?.overviewStatus === 'failed' || !!legacyFailure || !!overviewStep && overviewStep.status !== 'passed',
    dates: draft ? missingPlanDays({ days: restoredPlanningDays(run, result) }, draft) : [],
  };
}

/** Only decisions needed to schedule dates; full comparisons and evidence remain in the saved plan. */
export function schedulingOverview(plan: Omit<TravelPlan,'days'>, dates: string[]) {
  const segments = plan.stay.segments?.filter(segment => dates.some(date => date >= segment.checkIn && date <= segment.checkOut));
  return {
    title:plan.title, summary:plan.summary, fixedEvents:plan.fixedEvents?.filter(e=>dates.includes(e.date)),
    hotelDecision:(plan.hotelDecisions?.length ? plan.hotelDecisions : plan.hotelDecision ? [plan.hotelDecision] : []).filter(decision=>!decision.segmentKey || segments?.some(segment=>decision.segmentKey===`${segment.checkIn}:${segment.checkOut}:${segment.city}`)).map(decision=>({
      selectedKey:decision.selectedKey,status:decision.status,reason:decision.reason.slice(0,800),
      facts:decision.facts.filter(fact=>fact.candidateKey===decision.selectedKey).map(fact=>({dimension:fact.dimension,text:fact.text.slice(0,250),sourceId:fact.sourceId})).slice(0,12),
      gaps:decision.gaps.slice(0,6),
    })),
    stay:{ ...plan.stay, reason:plan.stay.reason?.slice(0,800), segments },
    budget:plan.budget.map(row=>({category:row.category,amount:row.amount,items:row.items,unpricedItems:row.unpricedItems,quoteChecks:row.quoteChecks,incomplete:row.incomplete,note:row.note?.slice(0,500)})),
    bookings:plan.bookings.filter(booking=>booking.category!=='hotel' || !plan.stay.segments?.length || segments?.some(segment=>segment.bookingId===booking.id)).map(booking=>({
      id:booking.id,title:booking.title,category:booking.category,city:booking.city,sourceIds:booking.sourceIds,
      options:booking.options.map((option, optionIndex) => ({ option, optionIndex })).filter(({ option, optionIndex }) => option.selected || segments?.some(segment=>segment.bookingId===booking.id && segment.optionIndex===optionIndex)).map(({ option, optionIndex }) => ({
        optionIndex,
        transportService: booking.category === 'transport' && option.transportService ? {
          mode: option.transportService.mode, operator: option.transportService.operator, serviceId: option.transportService.serviceId, fareClass: option.transportService.fareClass,
          departure: option.transportService.departure, arrival: option.transportService.arrival, sourceId: option.transportService.sourceId,
          segments: option.transportService.segments?.map(({ quote: _quote, ...leg }) => leg),
        } : undefined,
        name:option.name,selected:true,price:option.price,priceBasis:option.priceBasis,priceType:option.priceType,
        detail:option.detail.slice(0,1000),sourceIds:option.sourceIds,comparison:option.comparison && {area:option.comparison.area,commute:option.comparison.commute},
      })),
    })),
  };
}
