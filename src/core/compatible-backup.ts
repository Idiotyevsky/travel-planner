import { bookingFareConcerns, familyFareNeedsReview, withoutUnsettledFareCosts } from './booking-fares';
import { reconcileBookingCosts } from './booking-ledger';
import { budgetCategory } from './budget-category';
import { bookingChargeKind, bookingDepositLines, bookingExtraLines } from './booking-charges';
import { ledgerEntryLabels, netBookingPayment } from './booking-payments';
import { bookingRuleGroups, bookingRuleLabels, bookingRuleScope, bookingRuleStateLabels } from './booking-rule-evidence';
import { transportModeLabels } from './transport-mode';
import { flightSegmentText, transportServiceLabel, transportTimetable } from './transport-service';
import { budgetKnownAmount, requiredTripSchemaVersion, type HotelStayPrice, type SavedTrip } from './types';
import { utf8Length } from './trip-size';
import type { ExpenseLine } from './types';
import { hasChildren, hotelOccupancy, hotelPartyLabel, hotelRoomOccupancyLabel } from './travel-party';
import { mobilityRequirements } from './mobility';

export const compatibleBackupVersion = 2;
const legacyImportBytes = 10_000_000;
const money = (amount: number) => `¥${(amount / 100).toFixed(2)}`;

function removeRoomQuoteScope(rate: Partial<HotelStayPrice>) {
  if (rate.hotelQuote?.roomOccupancy) {
    delete rate.hotelQuote;
    rate.priceScope = 'page_reference';
    rate.appliesTo = '原分房金额供参考。分房和核价原文见完整备份。';
    if (rate.observedPrice?.kind === 'trip_quote') rate.observedPrice.kind = 'reference';
  }
  if (rate.policyObservation?.stayScope?.roomOccupancy) {
    delete rate.policyObservation.stayScope;
    rate.policyObservation.dateBound = false;
  }
  if (rate.estimate) delete rate.estimate.roomOccupancy;
  if (rate.observedPrice?.estimate) delete rate.observedPrice.estimate.roomOccupancy;
  delete rate.roomOccupancy;
}

export function prepareCompatibleTrip(original: SavedTrip) {
  const trip = structuredClone(original);
  const warnings: string[] = [];
  const note = (message: string, scope?: string) => {
    const text = `兼容资料 · ${message}`;
    warnings.push(text);
    trip.checks.push({ code: 'external_compatible_backup', severity: 'warning', message: text, scope });
  };
  const protectedIds = [...new Set([...trip.bookedIds, ...(trip.bookingPayments || []).map(payment => payment.bookingId)])];
  const protectedSet = new Set(protectedIds);
  const partyLines = original.plan.budget.flatMap(row => row.items || []).filter(line => line.partyFare && line.costId);
  const carriedPartyBookings = new Set<string>();
  let pricesWithheld = false;
  if (hasChildren(original.draft)) note(`同行 ${hotelPartyLabel(hotelOccupancy(original.draft))}。儿童入住与票务条件应按完整备份核对。`);
  if (trip.draft.roomAssignments) {
    const split = hotelRoomOccupancyLabel(hotelOccupancy(trip.draft));
    note(`原分房安排${split ? `为${split}` : '见完整备份'}。旧版金额供参考。`);
    delete trip.draft.roomAssignments;
  }
  for (const source of trip.sources) if (source.hotelContext?.requested.roomOccupancy || source.hotelContext?.observed.roomOccupancy) delete source.hotelContext;
  const forecast = withoutUnsettledFareCosts(trip);
  // A legacy reader cannot subtract a disputed fare from an opaque budget
  // subtotal. Remove its uncertain portion from the copy before projecting it.
  for (const [index, row] of trip.plan.budget.entries()) {
    const projected = forecast.plan.budget[index];
    if (projected === row) continue;
    const removed = (row.items || []).filter(line => !projected.items?.includes(line));
    const hasOnlyBoundLines = !!removed.length && removed.every(line => !!line.costId);
    if (hasOnlyBoundLines && projected.amount !== null) continue;
    row.items = projected.items;
    row.amount = null;
    row.incomplete = true;
    row.note = '原分类小计含待核票价，保留可识别的明细。';
    note(`「${row.category}」原小计${original.plan.budget[index].amount === null ? '待核' : ` ¥${original.plan.budget[index].amount}`}，旧版副本仅计入可明确归属的费用。`);
  }
  for (const [bookingIndex, booking] of trip.plan.bookings.entries()) {
    if (booking.ruleObservations?.length) {
      const groups = bookingRuleGroups(booking, trip.sources, { days: trip.plan.days });
      for (const group of groups) {
        const state = bookingRuleStateLabels[group.state];
        const quote = group.preferred?.rule.quote;
        note(`「${booking.title}」${bookingRuleScope(booking, group)} · ${bookingRuleLabels[group.kind]} · ${state}${quote ? `。${quote}` : '。各份网页原文保留在资料中。'}`, booking.id);
        const display = '适用条件与各份网页原文见兼容资料。';
        const option = group.optionIndex === undefined ? undefined : booking.options[group.optionIndex];
        if (group.kind === 'time') booking.when = '预约与放票适用条件见兼容资料。';
        if (group.kind === 'booking') booking.strategy = '订购步骤和适用条件见兼容资料。';
        if (group.kind === 'cancellation') {
          for (const candidate of option ? [option] : booking.options) candidate.cancellation = display;
        }
        if (group.kind === 'conditions') {
          for (const candidate of option ? [option] : booking.options) candidate.conditions = display;
        }
      }
      delete booking.ruleObservations;
    }
    for (const [index, option] of booking.options.entries()) {
      const concerns = bookingFareConcerns(original, original.plan.bookings[bookingIndex], index);
      const otherDate = concerns.some(concern => concern.issue === 'other_date');
      const familyPending = familyFareNeedsReview(original.draft, original.plan.bookings[bookingIndex], original.plan.bookings[bookingIndex].options[index], original.sources);
      const matchedParty = partyLines.filter(line => line.costId === option.costId);
      const party = matchedParty.length === 1 && (protectedSet.has(booking.id) || !option.priceIssue && !concerns.length && !familyPending) ? matchedParty[0] : undefined;
      if (party) {
        carriedPartyBookings.add(booking.id);
        note(`「${booking.title} · ${option.name}」同行票价 ¥${party.unitPrice}。${party.basis || '成人与儿童分项见完整备份'}。`, booking.id);
        option.price = party.unitPrice;
        option.priceBasis = 'total';
        option.priceType = 'estimate';
        option.evidence = '';
        option.priceText = '';
        option.appliesTo = '原行程核对的同行总价，分项和票价原文见完整备份。';
        delete option.priceScope;
        delete option.priceIssue;
      }
      if (!party && (option.priceIssue === 'quote_conflict' || concerns.length || familyPending)) {
        note(`「${booking.title} · ${option.name}」票价资料待核。${option.price === null ? '' : `原方案采用金额 ¥${option.price}。`}`, booking.id);
        if (!protectedSet.has(booking.id)) {
          pricesWithheld = true;
          option.price = null; option.priceType = 'unknown'; option.priceIssue = 'product_mismatch';
          delete option.estimate; delete option.priceScope; delete option.priceOrigin;
          option.evidence = ''; option.priceText = '';
          option.appliesTo = familyPending ? '成人与儿童适用票价待核。' : otherDate ? '原票价未覆盖当前使用日期，费用待核对。' : '报价原文存在分歧，费用待核对。';
        } else {
          if (option.priceIssue === 'quote_conflict') delete option.priceIssue;
          option.appliesTo = '采用金额供历史核对，实际报价见兼容资料。';
        }
      }
      for (const stay of option.stayPrices || []) if (stay.priceIssue === 'quote_conflict') {
        stay.priceIssue = 'product_mismatch';
        note(`「${booking.title} · ${option.name}」${stay.checkIn} 至 ${stay.checkOut} 的房价资料待核。`, booking.id);
      }
      if (option.transportService) {
        const timetable = transportTimetable(trip.sources, option);
        if (timetable) {
          const { service } = timetable, { departure, arrival } = service;
          const text = service.segments ? `联程航班 ${transportServiceLabel(service)}\n${service.segments.map(flightSegmentText).join('\n')}`
            : `${transportModeLabels[service.mode]} ${service.serviceId}${service.operator ? ` · ${service.operator}` : ''} · ${departure.date} ${departure.time} ${departure.station} → ${arrival.date} ${arrival.time} ${arrival.station}`;
          option.detail = `${option.detail ? option.detail + '\n' : ''}${text}`;
          note(`${text}。旧版以文字展示班次及站点资料。`, booking.id);
        } else note(`「${booking.title} · ${option.name}」班次证据见原备份资料，旧版仅保留现有日程。`, booking.id);
        delete option.transportService;
      }
      const compatibleExtras = (extras: ExpenseLine[] | undefined) => {
        if (!extras?.some(line => line.inclusion === 'included' || line.inclusion === 'optional' || ['optional', 'included'].includes(bookingChargeKind(line)))) return extras;
        const charges = { ...option, extras };
        const included = new Set([...bookingExtraLines(charges), ...bookingDepositLines(charges)]);
        for (const line of extras) if (!included.has(line)) {
          note(`「${booking.title} · ${option.name}」${line.label} ¥${line.unitPrice} × ${line.quantity}，${bookingChargeKind(line) === 'included' || line.inclusion === 'included' ? '已含在原价中' : '原方案未采用'}。`, booking.id);
        }
        return extras.filter(line => included.has(line));
      };
      removeRoomQuoteScope(option);
      for (const stay of option.stayPrices || []) removeRoomQuoteScope(stay);
      option.extras = compatibleExtras(option.extras);
      for (const stay of option.stayPrices || []) stay.extras = compatibleExtras(stay.extras);
    }
  }
  for (const day of trip.plan.days) for (const item of day.items) {
    if (!item.transportMode) continue;
    const label = transportModeLabels[item.transportMode];
    if (!item.transport.includes(label)) item.transport = `${label}${item.transport ? ` · ${item.transport}` : ''}`;
    delete item.transportMode;
  }
  for (const payment of trip.bookingPayments || []) {
    note(`「${payment.title}」原累计实付 ${money(payment.amountMinor)}，净实付 ${money(netBookingPayment(payment))}。旧版以文字展示账目资料。`, payment.bookingId);
    for (const entry of payment.entries || []) {
      note(`「${payment.title}」${ledgerEntryLabels[entry.kind]} ${money(entry.amountMinor)} · ${entry.basis} · ${entry.recordedAt}。`, payment.bookingId);
    }
  }
  delete trip.bookingPayments;
  if (trip.draft.fixedCommitments?.length) {
    for (const commitment of trip.draft.fixedCommitments) {
      note(commitment.kind === 'event' ? `${commitment.date} ${commitment.startTime}–${commitment.endTime} ${commitment.title} · ${commitment.location}，固定事项保留为日程和说明资料。`
        : `${commitment.date} 已确认当天不安排观光，旧版调整后需核对这项约束。`);
    }
  }
  if (trip.draft.budgetHardLimit) note('原需求采用预算硬上限，旧版调整后需复核已知和待核费用。');
  for (const requirement of mobilityRequirements(trip.draft)) note(`原行动要求：${requirement}。在旧版调整后需复核。`);
  if ((trip.research?.length || 0) > 100) {
    trip.research = trip.research!.slice(-100);
    note('兼容副本携带最近 100 条调用记录，完整调查过程见原备份资料。');
  }
  if (pricesWithheld) reconcileBookingCosts(trip.plan, trip.sources, trip.draft, [...new Set([...protectedIds, ...carriedPartyBookings])]);
  for (const row of trip.plan.budget) for (const line of row.items || []) delete line.partyFare;
  for (const booking of trip.plan.bookings) for (const option of booking.options) {
    for (const extra of option.extras || []) delete extra.partyFare;
    for (const stay of option.stayPrices || []) for (const extra of stay.extras || []) delete extra.partyFare;
  }
  if (trip.plan.budgetStrategy) for (const allocation of trip.plan.budgetStrategy.allocations) {
    const known = trip.plan.budget.filter(row => budgetCategory(row.category) === allocation.category).reduce((total, row) => total + budgetKnownAmount(row), 0);
    allocation.selected = Math.round(known * 100) / 100;
    allocation.remaining = Math.round((allocation.target - allocation.selected) * 100) / 100;
  }
  trip.schemaVersion = compatibleBackupVersion;
  if (requiredTripSchemaVersion(trip) > compatibleBackupVersion) throw new Error('兼容副本仍有旧版无法识别的字段');
  if (warnings.length && trip.status === 'complete') trip.status = 'needs_review';
  return { trip, warnings };
}

export function assertCompatibleBackupSize(contents: string) {
  if (utf8Length(contents) > legacyImportBytes) throw new Error('当前兼容副本超过旧版的 10 MB 导入上限，请保留完整备份并使用新版打开。');
}
