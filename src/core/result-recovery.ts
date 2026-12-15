import { parseOverview } from './overview-parser';
import { verifyBookingEvidence } from './agent';
import { enforceCtripHotels } from './hotels';
import { BudgetController } from './budget';
import { checkPlan, parseJson, parsePlan, safeUrl } from './validation';
import { verifyMediaReferences } from './media';
import type { SavedTrip } from './types';

export const canRecoverOverview = (trip: SavedTrip) => trip.kind === 'ai' && !!trip.rawResponse && trip.checks.some(check => check.message.includes('方案总览待完善')) && trip.plan.bookings.every(booking => /^research-(hotel|ticket)$/.test(booking.id));

/** Restore retained model output locally; never rerun research or overwrite the source trip. */
export function recoverOverviewCopy(trip: SavedTrip): SavedTrip {
  if (!canRecoverOverview(trip)) throw new Error('这份行程没有可恢复的总览记录');
  for (const part of trip.rawResponse!.split('\n\n---\n\n')) {
    let parsed: ReturnType<typeof parseOverview>;
    try { parsed = parseOverview(parseJson(part)); } catch { continue; }
    if (!parsed.overview.bookings.some(booking => !/^research-/.test(booking.id))) continue;
    const plan = { ...structuredClone(trip.plan), ...parsed.overview, days: structuredClone(trip.plan.days) };
    for (const booked of trip.plan.bookings.filter(booking => trip.bookedIds.includes(booking.id))) plan.bookings = [structuredClone(booked), ...plan.bookings.filter(booking => booking.id !== booked.id)];
    const urls = new Set(trip.sources.map(source => safeUrl(source.url)).filter((url): url is string => !!url));
    verifyBookingEvidence(plan, trip.sources, urls);
    enforceCtripHotels(plan, trip.sources, trip.bookedIds);
    verifyMediaReferences(plan, trip.sources);
    plan.title = `${plan.title.slice(0, 105)} · 恢复副本`;
    const cleanPlan = parsePlan(JSON.stringify(plan), new Set(trip.sources.map(source => source.id)));
    const budget = new BudgetController(trip.draft);
    if (trip.plan.budgetStrategy) budget.strategy = structuredClone(trip.plan.budgetStrategy);
    budget.useStayNights(cleanPlan);
    budget.sync(cleanPlan);
    const now = new Date().toISOString();
    const copy: SavedTrip = { ...structuredClone(trip), id: crypto.randomUUID(), createdAt: now, updatedAt: now, plan: cleanPlan, status: 'needs_review', checks: [
      ...checkPlan(cleanPlan, trip.draft),
      { severity: 'warning', message: '已从本机保存的原始结果恢复预订与费用，未重新联网核价。每日安排仍来自原方案，酒店、交通与时间冲突尚未重新规划；原记录已保留。' },
      ...parsed.warnings.map(message => ({ severity: 'warning' as const, message })),
    ] };
    delete copy.lastAdjustment;
    return copy;
  }
  throw new Error('已保存的原始结果中没有找到可恢复的具体预订，原记录保持不变');
}
