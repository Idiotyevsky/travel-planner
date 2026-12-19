import { fixedCommitmentErrors, fixedEventChecks } from './fixed-events';
import { missingPlanDays } from './planning-context';
import { budgetKnownAmount, draftSchema, planSchema, type Check, type Source, type TravelPlan, type TripDraft } from './types';
import { jsonrepair } from 'jsonrepair';
import { unconfirmedRoute } from './trip-route';
import { railScheduleChecks } from './fare-research';
import { admissionChecks } from './admission';
import { jointChecks, missingRequiredPlaces, overnightTransportNights } from './plan-consistency';
import { dateNumber, validStayDates, nightsBetween } from './dates';
import { lodgingOptionTotal, segmentChoice } from './lodging';
import { checkNightCoverage } from './night-coverage';
import { budgetOverview, hardBudgetChecks, totalBudget, type BudgetOverview } from './budget-limits';
import { draftPartyErrors } from './travel-party';
import { mealDietChecks } from './meal-diet';
import { editedVenueHoursChecks } from './venue-hours';
import { ticketAdmissionChecks } from './booking-fares';
export { dateNumber } from './dates';
export { totalBudget } from './budget-limits';

export function tripDates(draft: Pick<TripDraft, 'startDate' | 'endDate'>): string[] {
  const start = dateNumber(draft.startDate), end = dateNumber(draft.endDate);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start >= 14 * 86400000) return [];
  return Array.from({ length: Math.round((end - start) / 86400000) + 1 }, (_, i) => new Date(start + i * 86400000).toISOString().slice(0, 10));
}
export function timeMinutes(value: string): number {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return NaN;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}
export const estimatedTotal = (plan: Pick<TravelPlan, 'budget'>) => Math.round(plan.budget.reduce((sum, item) => sum + budgetKnownAmount(item), 0) * 100) / 100;
export const hotelBudgetError = (draft: TripDraft) => draft.hotelBudgetStrict && draft.hotelNightlyBudget == null ? '设置房价上限时请填写金额，或取消“房价不可超过这个金额”' : draftSchema.shape.hotelNightlyBudget.safeParse(draft.hotelNightlyBudget).success ? '' : '住宿预期预算请填写大于 0、且不超过 10,000,000 的金额，或留空自动安排';

export function draftErrors(draft: TripDraft): string[] {
  const errors: string[] = draftPartyErrors(draft);
  if (!draft.origin.trim()) errors.push('请填写出发地');
  if (!draft.destination.trim()) errors.push('请填写目的地');
  if (draft.waypoints?.some(name => !name.trim())) errors.push('请填写途经地名称，或删除空白途经地');
  if (!tripDates(draft).length) errors.push('请选择有效的出发与返回日期，第一版支持 1～14 天');
  if (!Number.isFinite(timeMinutes(draft.startTime)) || !Number.isFinite(timeMinutes(draft.endTime))) errors.push('请填写有效的出发和返回时间');
  if (draft.startDate === draft.endDate && timeMinutes(draft.startTime) >= timeMinutes(draft.endTime)) errors.push('当天返回时，返回时间必须晚于出发时间');
  if (draft.budget <= 0) errors.push('请填写大于 0 的预算');
  if (hotelBudgetError(draft)) errors.push(hotelBudgetError(draft));
  errors.push(...fixedCommitmentErrors(draft));
  const parsed = draftSchema.safeParse(draft);
  if (!parsed.success && parsed.error.issues.some(issue => issue.path[0] !== 'fixedCommitments')) errors.push('请检查人数、金额及文字长度是否有效');
  return errors;
}

export function checkPlan(plan: TravelPlan, draft: TripDraft, budget: BudgetOverview = budgetOverview(plan, draft), sources?: readonly Source[], now = Date.now()): Check[] {
  const checks: Check[] = fixedEventChecks(plan,draft);
  checks.push(...mealDietChecks(plan, draft, sources, now));
  checks.push(...jointChecks(plan,draft));
  checks.push(...railScheduleChecks(plan,draft,sources || [],now));
  checks.push(...admissionChecks(plan,sources || [],now));
  checks.push(...editedVenueHoursChecks(plan.days, sources, now));
  checks.push(...ticketAdmissionChecks({ plan, draft, sources: sources || [] }, now));
  const unfinished = missingPlanDays(plan,draft);
  if (unfinished.length) checks.push({severity:'error',code:'missing_daily_plan',message:`${unfinished.join('、')}尚未生成有效的每日安排，占位内容不能作为完成的行程。`});
  checks.push(...checkNightCoverage(plan, draft));
  const pendingRoute = unconfirmedRoute(plan, draft);
  const missing = missingRequiredPlaces(plan, draft);
  for (const name of missing) checks.push({
    severity: 'error', code: 'missing_required_place', scope: name,
    message: `必去地点尚未落实：${name}。可调整游览顺序或减少可选景点。`,
  });
  if (pendingRoute.length) checks.push({ severity: 'warning', message: `尚未能从每日安排确认完整途经顺序，以下地点需要核对：${pendingRoute.join(' → ')}。方案已保留，可继续调整。` });
  const dates = tripDates(draft);
  if (JSON.stringify(plan.days.map(day => day.date)) !== JSON.stringify(dates)) checks.push({ severity: 'error', message: '行程日期没有完整覆盖旅行日期，或日期顺序不正确。' });
  plan.days.forEach((day, dayIndex) => {
    let previousEnd = -1;
    day.items.forEach(item => {
      const start = timeMinutes(item.start), end = timeMinutes(item.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) checks.push({ severity: 'error', message: `${day.date}「${item.title}」的时间格式或起止顺序有误。` });
      if (start < previousEnd) checks.push({ severity: 'error', message: `${day.date}「${item.title}」与前一项时间重叠。` });
      previousEnd = end;
      if (dayIndex === 0 && start < timeMinutes(draft.startTime)) checks.push({ severity: 'error', message: '首日安排早于最早出发时间。' });
      if (dayIndex === plan.days.length - 1 && end > timeMinutes(draft.endTime)) checks.push({ severity: 'error', message: '末日安排超过最晚到家时间。' });
    });
  });
  const last = plan.days.at(-1)?.items.at(-1);
  for (const booking of plan.bookings) {
    if (booking.category!=='transport' || !draft.origin || draft.origin===draft.destination) continue;
    const service=booking.options.find(o=>o.selected)?.transportService;
    if (!service || service.arrival.date!==draft.endDate || !service.arrival.station.startsWith(draft.origin.replace(/市$/,''))) continue;
    const rides=plan.days.at(-1)?.items || [];
    if (!rides.some(item=>item.category==='transport' && item.start===service.departure.time && item.end===service.arrival.time &&
        (item.title.includes(service.serviceId) || item.bookingId===booking.id)) && service.departure.date===draft.endDate) {
      checks.push({severity:'warning',code:'return_connection_pending',scope:booking.id,
        message:'末日未按已选返程安排 '+service.serviceId+' '+service.departure.station+' '+service.departure.time+' → '+service.arrival.station+' '+service.arrival.time+'，请补齐进站、乘车和到家接驳，核对游览时间。'});
    }
  }
  if (last && ['rail', 'air', 'coach', 'ferry'].includes(last.transportMode ?? '') &&
      timeMinutes(last.end) <= timeMinutes(draft.endTime) && !/到家|抵家|家门/.test(last.title)) {
    checks.push({ severity: 'warning', code: 'return_connection_pending',
      message: '返程只安排到车站、码头或机场。请补充回家接驳，再确认能否在 ' + draft.endTime + ' 前到家。' });
  }
  const total = estimatedTotal(plan);
  if (budget.hard) checks.push(...hardBudgetChecks(budget));
  else if (total > totalBudget(draft)) checks.push({ severity: 'warning', message: `预计总费用 ¥${total.toFixed(0)}，比目标预算 ¥${totalBudget(draft).toFixed(0)} 高 ¥${(total - totalBudget(draft)).toFixed(0)}。方案已保留，可调整住宿、交通或游玩项目。` });
  const hotelNights = plan.stay.nights ?? plan.budgetStrategy?.nights ?? Math.max(0, dates.length - 1);
  if (plan.stay.segments?.length) {
    const segments = [...plan.stay.segments].sort((a, b) => a.checkIn.localeCompare(b.checkIn));
    const nights = segments.reduce((sum, segment) => sum + (Date.parse(segment.checkOut) - Date.parse(segment.checkIn)) / 86400000, 0);
    if (segments.some((segment, index) => !validStayDates(segment.checkIn, segment.checkOut) || segment.checkIn < draft.startDate || segment.checkOut > draft.endDate || index > 0 && segment.checkIn < segments[index - 1].checkOut)) checks.push({ severity: 'error', message: '住宿日期段存在越界、重叠或无效入住/退房日期。' });
    if (nights !== hotelNights) checks.push({ severity: 'error', message: `住宿日期段合计${nights}晚，与费用采用的${hotelNights}晚不一致。` });
    for (const segment of segments) if (segment.bookingId && !segmentChoice(plan, segment)) checks.push({ severity: 'error', message: `${segment.city} ${segment.checkIn}住宿段引用的酒店或房型不存在或选择不明确。` });
  }
  const travelNights = overnightTransportNights(plan), maxHotelNights = Math.max(0, dates.length - 1 - travelNights.length);
  if (travelNights.length && hotelNights > maxHotelNights) checks.push({ severity: 'error', message: `${travelNights.join('、')}的跨夜交通已有次日续程安排；本行程酒店最多${maxHotelNights}晚，当前却按${hotelNights}晚计算，住宿费用存在重复。已订房费须按实际订单核对。` });
  if (draft.hotelNightlyBudget != null && !hotelBudgetError(draft) && hotelNights > 0) {
    const selected = plan.stay.segments?.length ? plan.stay.segments.flatMap(segment => { const choice = segmentChoice(plan, segment, draft); return choice ? [{ ...choice, nights: nightsBetween(segment.checkIn, segment.checkOut) }] : []; }) : plan.bookings.filter(booking => booking.category === 'hotel').flatMap(booking => booking.options.filter(option => option.selected).map(option => ({ booking, option, nights: hotelNights })));
    for (const { booking, option, nights } of selected) {
      const units = (draft.roomCount ?? Math.ceil(draft.travelers / 2)) * nights;
      if (option.price === null || option.priceType === 'unknown' || option.priceBasis === 'unknown') {
        checks.push({ severity: 'warning', message: `${booking.title}尚无可比较的每晚报价，暂无法判断是否满足住宿预期 ¥${draft.hotelNightlyBudget}/间/晚。` });
      } else {
        const hotelTotal = lodgingOptionTotal(option, draft, nights)!;
        const nightly = Math.round(hotelTotal / units * 100) / 100;
        const gap = Math.round((hotelTotal - draft.hotelNightlyBudget * units) * 100) / 100;
        if (gap > 0) checks.push({ severity: 'warning', message: `${booking.title}含附加费折合 ¥${nightly}/间/晚，超出住宿预期 ¥${draft.hotelNightlyBudget}/间/晚，全程住宿差额 ¥${gap}。方案已保留，原住宿预期未更改。` });
      }
    }
  }
  if (plan.budget.some(item => item.amount === null)) checks.push({ severity: 'warning', message: '仍有费用缺少估算依据，当前只显示可估算部分，不能据此判断全程在预算内。' });
  if (total === 0) checks.push({ severity: 'warning', message: '费用尚未形成有效估算，请补充后再预订。' });
  if (!checks.some(check => check.severity === 'error')) checks.push({ severity: 'info', message: '已检查日期覆盖与时间顺序；预算差额单独展示。' });
  checks.push({ severity: 'info', message: '费用用于规划，包含参考价和预算估算；实际订购价格、库存与适用条件在订购说明中分别标注。' });
  return checks;
}

export function safeUrl(value: string): string | undefined {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined; } catch { return undefined; }
}
export function parseJson(text: string): unknown {
  const clean = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return restorePlanSections(JSON.parse(clean)); } catch { /* Repair punctuation without changing the model's values. */ }
  const repaired: unknown = JSON.parse(jsonrepair(clean));
  // A premature root brace can be repaired into [object, key, ':', value, ...].
  // Reassemble only the known plan fields; never guess or replace their values.
  if (Array.isArray(repaired) && repaired[0] && typeof repaired[0] === 'object' && !Array.isArray(repaired[0])) {
    const allowed = new Set(['title', 'summary', 'budget', 'bookings', 'stay', 'nightAssignments', 'fixedEvents', 'packing', 'tips', 'budgetActions', 'days']);
    const root = { ...repaired[0] } as Record<string, unknown>;
    let cursor = 1;
    while (cursor + 2 < repaired.length && typeof repaired[cursor] === 'string' && allowed.has(repaired[cursor]) && repaired[cursor + 1] === ':') {
      root[repaired[cursor]] = repaired[cursor + 2]; cursor += 3;
    }
    if (cursor === repaired.length) return restorePlanSections(root);
  }
  return restorePlanSections(repaired);
}

function restorePlanSections(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const root = value as Record<string, unknown>;
  if (typeof root.title !== 'string' || !Array.isArray(root.bookings)) return value;
  // jsonrepair can turn a missing closing array into [...bookings, 'stay', ':', value].
  // Recover an entire unambiguous suffix, never discard a partial or unknown field.
  const keys = new Set(['stay', 'nightAssignments', 'fixedEvents', 'packing', 'tips', 'budgetActions', 'days']);
  const start = root.bookings.findIndex(item => typeof item === 'string' && keys.has(item));
  if (start >= 0) {
    const tail = root.bookings.slice(start), recovered: Record<string, unknown> = {};
    let cursor = 0;
    while (cursor + 2 < tail.length && typeof tail[cursor] === 'string' && keys.has(tail[cursor]) && tail[cursor + 1] === ':' && !Object.hasOwn(root, tail[cursor]) && !Object.hasOwn(recovered, tail[cursor])) {
      recovered[tail[cursor]] = tail[cursor + 2]; cursor += 3;
    }
    if (cursor === tail.length) { Object.assign(root, recovered); root.bookings = root.bookings.slice(0, start); }
  }
  // A missing closing booking brace may nest otherwise valid plan sections in
  // the final booking. Move only uniquely present, known sections; never infer values.
  for (const key of keys) {
    if (Object.hasOwn(root, key)) continue;
    const holders = (root.bookings as unknown[]).filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item) && Object.hasOwn(item, key));
    if (holders.length === 1) { root[key] = holders[0][key]; delete holders[0][key]; }
  }
  return root;
}
export function parsePlan(text: string, allowedSources: Set<string>): TravelPlan {
  const plan = planSchema.parse(parseJson(text));
  for (const day of plan.days) for (const item of day.items) item.sourceIds = item.sourceIds.filter(id => allowedSources.has(id));
  const seen = new Set<string>();
  const reserved = new Set(plan.bookings.map(booking => booking.id));
  const duplicates = new Set(plan.bookings.filter((booking, index) => plan.bookings.findIndex(other => other.id === booking.id) !== index).map(booking => booking.id));
  if (plan.stay.segments?.some(segment => segment.bookingId && duplicates.has(segment.bookingId)) || plan.nightAssignments?.some(night => night.bookingId && duplicates.has(night.bookingId)) || plan.days.some(day => day.items.some(item => item.bookingId && duplicates.has(item.bookingId)))) throw new Error('重复预订编号的引用不明确，未采用该方案；请生成唯一编号并明确住宿和活动对应项目');
  plan.bookings.forEach((booking, index) => {
    booking.url = safeUrl(booking.url) ?? '';
    booking.sourceIds = booking.sourceIds.filter(id => allowedSources.has(id));
    if (!booking.id || seen.has(booking.id)) {
      let suffix = index + 1;
      while (reserved.has(`booking-${suffix}`) || seen.has(`booking-${suffix}`)) suffix++;
      booking.id = `booking-${suffix}`; reserved.add(booking.id);
    }
    seen.add(booking.id);
    booking.options.forEach(option => {
      option.url = safeUrl(option.url) ?? '';
      option.sourceIds = option.sourceIds.filter(id => allowedSources.has(id));
    });
  });
  return plan;
}
