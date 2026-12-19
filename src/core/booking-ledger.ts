import { bookingOptionCharges, partyFareCharges } from './booking-charges';
import { budgetCategory } from './budget';
import { findProductPriceEvidence } from './product-price-evidence';
import { bookingLocked } from './booked-activities';
import { currentTicketPrice, familyFareGap, familyFareNeedsReview } from './booking-fares';
import { transportPartyFare } from './transport-service';
import { hasChildren } from './travel-party';
import { budgetKnownAmount, budgetRowSchema, expenseTotal, type Check, type ExpenseLine, type SavedTrip, type Source, type TravelPlan, type TripDraft } from './types';

type Booking = TravelPlan['bookings'][number];
type Option = Booking['options'][number];
type Row = TravelPlan['budget'][number];
type Plan = Pick<TravelPlan, 'bookings' | 'budget'> & Partial<Pick<TravelPlan, 'days' | 'budgetStrategy'>>;
type Entry = { booking: Booking; option: Option; index: number; id: string; aliases: string[]; booked: boolean; extraIds: Set<string>; ambiguousId: boolean };

const normalized = (text: string) => text.replace(/[\s（）()·、，,:：/]/g, '').toLowerCase();
const excludedFromBudget = /不计入|不含|预算外|另行支付/;

function entryFor(booking: Booking, option: Option, booked: boolean): Entry {
  const index = booking.options.indexOf(option);
  const prefix = `${booking.id}:option:`;
  const name = normalized(option.name);
  const duplicate = booking.options.filter(item => normalized(item.name) === name).length > 1;
  const stable = `${prefix}${JSON.stringify(duplicate ? [name, index] : [name])}`;
  const old = `${prefix}${index}`;
  return { booking, option, index, id: stable, aliases: [stable, old], booked, extraIds: new Set(), ambiguousId: false };
}

function bookingEntries(plan: Plan, bookedIds: readonly string[]): Entry[] {
  const entries = plan.bookings.flatMap(booking => booking.options.map(option => entryFor(booking, option, bookedIds.includes(booking.id))));
  const owners = new Map<string, Set<Option | ExpenseLine>>();
  const register = (id: string | undefined, target: Option | ExpenseLine) => {
    if (!id?.trim()) return;
    const current = owners.get(id) ?? new Set();
    current.add(target);
    owners.set(id, current);
  };
  for (const entry of entries) {
    const baseIds = [...entry.aliases, entry.option.costId].filter((id): id is string => !!id?.trim());
    for (const id of baseIds) register(id, entry.option);
    for (const fee of entry.option.extras || []) {
      register(fee.costId, fee);
      for (const id of baseIds) register(extraId(entry, fee, id), fee);
    }
  }
  const shared = (id: string | undefined) => !!id && (owners.get(id)?.size ?? 0) > 1;
  for (const entry of entries) {
    const declared = entry.option.costId;
    const fees = entry.option.extras || [];
    const explicitExtras = fees.flatMap(fee => fee.costId?.trim() ? [fee.costId] : []);
    const id = declared?.trim() && !entry.aliases.includes(declared) ? declared : entry.id;
    entry.ambiguousId = [declared, id, ...entry.aliases, ...explicitExtras, ...fees.map(fee => extraId(entry, fee, id))].some(shared);
    if (entry.ambiguousId) continue;
    if (id !== entry.id) {
      entry.id = id;
      entry.aliases.push(id);
    }
    entry.extraIds = new Set(explicitExtras);
  }
  return entries;
}

function activeOptions(booking: Booking, booked: boolean): Option[] {
  const selected = booking.options.filter(option => option.selected);
  return !selected.length && booked && booking.options.length === 1 ? booking.options : selected;
}

function matchesProduct(label: string, { booking, option }: Entry) {
  const title = normalized(booking.title), name = normalized(option.name), value = normalized(label);
  if (title === value || name === value) return value.length >= 3;
  const service = option.transportService;
  if (booking.category==='transport' && service?.mode==='rail') {
    const from = service.departure.station.replace(/站$/, '');
    const to = service.arrival.station.replace(/站$/, '');
    const route = from+'→'+to;
    const compact = (s:string) => normalized(s.replace(/站(?=→| |$)/g,'').replace(/站(?=[GDCS])/g,''));
    if ([route+service.serviceId+service.fareClass,service.serviceId+route+service.fareClass].some(form=>compact(label)===compact(form))) return true;
  }
  if (booking.category==='ticket' && booking.options.length===1 && /免费|预约/.test(title) &&
      title.replace(/免费实名预约$|免费预约$/,'')===value.replace(/免费实名预约$|免费预约$/,'')) return true;
  const venue = title.replace(/门票$/, '');
  if (booking.category==='ticket' && venue.length>=3 && booking.options.length===1 &&
      /^(?:全价成人门票|成人全价票|成人票|成人门票|全价票|全票)$/.test(name.replace(venue,'')) &&
      value.startsWith(venue) && /^(?:全价成人门票|成人全价票|成人票|成人门票|全价票|全票)$/.test(value.slice(venue.length))) return true;
  return name.length >= 3 && venue.length >= 2 && value.includes(name) && value.includes(venue) &&
    booking.options.filter(alternative => normalized(alternative.name).length >= 3 && value.includes(normalized(alternative.name))).length === 1;
}

function matchesBaseLine(label: string, entry: Entry) {
  if (!matchesProduct(label, entry)) return false;
  const value = normalized(label);
  if (value === normalized(entry.booking.title) || value === normalized(entry.option.name)) return true;
  return !entry.option.extras?.some(extra => normalized(extra.label) && value.endsWith(normalized(extra.label)));
}

function usableRow(row: Row, entry: Entry, draft: TripDraft) {
  return !excludedFromBudget.test(row.category) && (entry.booking.category !== 'transport' || draft.includeTransport || budgetCategory(row.category) === 'local');
}

function categoryFor(entry: Entry): 'tickets' | 'local' | 'intercity' {
  if (entry.booking.category === 'ticket') return 'tickets';
  return budgetCategory(entry.booking.title) === 'local' ? 'local' : 'intercity';
}

function compatibleRow(plan: Plan, entry: Entry, draft: TripDraft, active: Entry[], charges: ReturnType<typeof bookingOptionCharges>) {
  const category = categoryFor(entry);
  if (category === 'intercity' && !draft.includeTransport) return;
  const rows = plan.budget.filter(row => usableRow(row, entry, draft) && budgetCategory(row.category) === category);
  if (rows.length > 1) return;
  const row = rows[0];
  if (row) {
    // An opaque subtotal or an unrelated estimate might already include this
    // transaction. Keep it intact unless its existing lines identify purchases.
    if (row.items?.length) return row.items.every(line => line.costId && !matchesBaseLine(line.label, entry)) ? row : undefined;
    if (!row.amount) return row;
    const solePurchase = active.filter(candidate => categoryFor(candidate) === category).length === 1;
    const matchingSubtotal = charges.base && (row.amount === expenseTotal([charges.base]) || row.amount === charges.amount);
    return solePurchase && matchingSubtotal ? row : undefined;
  }
  const opaque = category === 'tickets' ? /游览|活动|门票|票务/ : /交通|列车|车票|机票|铁路/;
  if (plan.budget.some(row => !budgetCategory(row.category) && !excludedFromBudget.test(row.category) && opaque.test(row.category) && budgetKnownAmount(row) > 0)) return;
  if (plan.budget.length >= 15) return;
  const label = { tickets: '景区门票', intercity: '往返大交通', local: '市内交通' }[category];
  const added = { category: label, amount: 0, note: '按已选预订项目与计费口径计算。', items: [] };
  plan.budget.push(added);
  return added;
}

function addDayCost(plan: Plan, entry: Entry, amount: number | null) {
  const unambiguous = activeOptions(entry.booking, entry.booked).length === 1;
  let firstDate: string | undefined;
  for (const day of [...(plan.days || [])].sort((first, second) => first.date.localeCompare(second.date))) {
    for (const item of day.items) {
      if (item.bookingId !== entry.booking.id || (item.optionIndex !== undefined ? item.optionIndex !== entry.index : !unambiguous)) continue;
      item.costId = entry.id;
      delete item.costIncludedAt;
      item.cost = firstDate ? null : amount;
      if (firstDate) item.costIncludedAt = firstDate;
      if (amount !== null) firstDate ||= day.date;
    }
  }
}

function extraId(entry: Entry, line: ExpenseLine, ownerId = entry.id) {
  const name = normalized(line.label);
  const matching = entry.option.extras?.filter(other => normalized(other.label) === name) ?? [];
  return `${ownerId}:extra:${JSON.stringify(matching.length > 1 ? [name, matching.indexOf(line)] : [name])}`;
}

function differingLinesWithSameId(lines: { line: ExpenseLine }[]) {
  const seen = new Map<string, string>();
  for (const { line } of lines) {
    if (!line.costId) continue;
    const fingerprint = JSON.stringify([normalized(line.label), line.unitPrice, line.quantity, line.chargeType, line.inclusion, line.selected, line.partyFare]);
    const prior = seen.get(line.costId);
    if (prior && prior !== fingerprint) return true;
    seen.set(line.costId, fingerprint);
  }
  return false;
}

function ownsExtraId(entry: Entry, id: string | undefined, declaredIds: Set<string>) {
  return !!id && (entry.extraIds.has(id) || !declaredIds.has(id) && entry.aliases.some(alias => id.startsWith(`${alias}:extra:[`)));
}

function extraLineMatches(line: ExpenseLine, extra: ExpenseLine, row: Row, primaryRow: Row, entry: Entry, active: Entry[]) {
  const name = normalized(extra.label);
  if (line.costId || !name) return false;
  if (matchesProduct(line.label, entry) && normalized(line.label).includes(name)) return true;
  return row === primaryRow && normalized(line.label) === name && line.unitPrice === extra.unitPrice && line.quantity === extra.quantity &&
    active.filter(candidate => candidate.option.extras?.some(fee => normalized(fee.label) === name && fee.unitPrice === extra.unitPrice && fee.quantity === extra.quantity)).length === 1;
}

function dropObsoleteChoices(plan: Plan, active: Entry[], entries: Entry[], declaredIds: Set<string>) {
  const obsolete = entries.filter(entry => {
    if (entry.booking.category === 'hotel' || entry.booked || entry.option.selected || entry.ambiguousId || entry.option.costId !== entry.id || !entry.option.costId) return false;
    const selected = active.filter(candidate => candidate.booking === entry.booking);
    return selected.length === 1 && !selected[0].ambiguousId && (selected[0].option.price !== null || !!selected[0].option.priceIssue);
  });
  const conflicts = new Set<Booking>();
  if (!obsolete.length) return conflicts;
  const matchesRetired = (entry: Entry, id?: string) => id === entry.id || ownsExtraId(entry, id, declaredIds);
  const lines = plan.budget.flatMap(row => (row.items || []).map(line => ({ line })));
  for (const entry of obsolete) {
    if (differingLinesWithSameId(lines.filter(({ line }) => matchesRetired(entry, line.costId)))) conflicts.add(entry.booking);
  }
  const retired = (costId?: string) => obsolete.some(entry => !conflicts.has(entry.booking) && matchesRetired(entry, costId));
  for (const row of plan.budget) {
    if (row.items?.some(line => retired(line.costId))) {
      row.items = row.items.filter(line => !retired(line.costId));
      row.amount = expenseTotal(row.items);
    }
    if (row.unpricedItems?.some(line => retired(line.costId))) {
      row.unpricedItems = row.unpricedItems.filter(line => !retired(line.costId));
      row.incomplete = row.unpricedItems.length > 0;
    }
  }
  return conflicts;
}

export function bookingCostProjection(trip: Pick<SavedTrip, 'plan' | 'draft' | 'bookedIds' | 'bookingPayments' | 'sources'>, booking: Booking, option: Option) {
  const booked = bookingLocked(trip, booking.id);
  const entry = bookingEntries(trip.plan, trip.bookedIds).find(item => item.booking === booking && item.option === option) ?? entryFor(booking, option, booked);
  const matching = booked && !entry.ambiguousId ? trip.plan.budget.flatMap(row => row.items || []).filter(line => !!line.costId && entry.aliases.includes(line.costId)) : [];
  const existing = differingLinesWithSameId(matching.map(line => ({ line }))) ? undefined : matching[0];
  if (existing?.partyFare) return partyFareCharges(existing.partyFare);
  if (booking.category === 'transport' && option.transportService && hasChildren(trip.draft)) {
    if (existing) return { amount: expenseTotal([existing]), base: existing, quantity: existing.quantity, extras: [], deposit: [] };
    const group = transportPartyFare(trip.draft, trip.sources, option);
    if (group) return partyFareCharges(group.lines);
    return bookingOptionCharges({ ...option, price: null }, trip.draft.travelers);
  }
  return bookingOptionCharges(currentTicketPrice(trip, booking, option), trip.draft.travelers, booked ? { quantity: existing?.quantity } : undefined);
}

/** Move a selected product's existing or provably absent charge into one reusable ledger. */
export function reconcileBookingCosts(plan: Plan, sources: Source[], draft: TripDraft, bookedIds: readonly string[] = [], approved?: Pick<SavedTrip, 'plan' | 'draft'>): Check[] {
  const checks: Check[] = [];
  const entries = bookingEntries(plan, bookedIds);
  const active = entries.filter(entry => entry.booking.category !== 'hotel' && activeOptions(entry.booking, entry.booked).includes(entry.option));
  const declaredIds = new Set(entries.flatMap(entry => [...entry.aliases, entry.option.costId, ...(entry.option.extras || []).map(fee => fee.costId)]
    .filter((id): id is string => !!id?.trim())));
  const conflictingRetirements = dropObsoleteChoices(plan, active, entries, declaredIds);

  for (const entry of active) {
    const { booking, option, id, aliases, booked } = entry;
    const rows = plan.budget.filter(row => usableRow(row, entry, draft));
    const lines = rows.flatMap(row => (row.items || []).map(line => ({ row, line })));
    const owned = lines.filter(({ line }) => !!line.costId && aliases.includes(line.costId) && (!active.some(other => other !== entry && other.id === line.costId) || line.costId === id));
    const byLabel = owned.length ? [] : lines.filter(({ line }) => !line.costId && matchesBaseLine(line.label, entry) && active.filter(candidate => matchesBaseLine(line.label, candidate)).length === 1);
    const matches = owned.length ? owned : byLabel;
    const datedFarePending = !booked && booking.category === 'transport' && !!option.transportService && option.price === null;
    const mixedTransport = booking.category === 'transport' && !!option.transportService && hasChildren(draft);
    const group = mixedTransport && (!booked || !matches.length) ? transportPartyFare(draft, sources, option) : undefined;
    const familyPending = mixedTransport ? !group && (!booked || !matches.length) : !booked && familyFareNeedsReview(draft, booking, option, sources);
    if (familyPending) checks.push({ severity: 'warning', code: 'booking_price_party', scope: booking.id, message: `${booking.title}的${familyFareGap}。` });
    const historicalGroup = booked && matches.some(({ line }) => !!line.partyFare);
    const rejected = !historicalGroup && (familyPending || datedFarePending || !!option.priceIssue && (!booked || option.price === null) || option.price === null && /错误金额|金额.*不符/.test(option.appliesTo));
    if (entry.ambiguousId || conflictingRetirements.has(booking) || differingLinesWithSameId(owned)) {
      if (rejected) addDayCost(plan, entry, null);
      checks.push({ severity: 'warning', code: 'booking_cost_ambiguous', scope: id, message: `${booking.title}的费用编号对应多项记录，原费用保留供核对。` });
      continue;
    }
    if (!owned.length && byLabel.length > 1 && !rejected) {
      checks.push({ severity: 'warning', code: 'booking_cost_ambiguous', scope: id, message: `${booking.title}的旧费用明细有多处匹配，已保留原记录供核对。` });
      continue;
    }
    const previous = matches[0];
    if (!rejected && option.price === null && previous && (previous.line.quantity === draft.travelers || previous.line.quantity === 1)) {
      const cited = sources.filter(source => source.state !== 'blocked' && option.sourceIds.includes(source.id));
      const alternatives = booking.options.filter(alternative => alternative !== option).map(alternative => alternative.name);
      if (cited.some(source => findProductPriceEvidence(source.content || source.excerpt, option.name, previous.line.unitPrice, { alternatives }))) {
        option.price = previous.line.unitPrice;
        option.priceType = 'estimate';
        option.priceBasis = previous.line.quantity === draft.travelers ? 'person' : 'total';
        option.appliesTo = `沿用已列预算的参考金额；${previous.line.basis || previous.line.label}。实际预约、库存另行核查。`;
      }
    }
    const approvedLine = booked ? approved?.plan.budget.flatMap(row => row.items || []).find(line => !!line.costId && aliases.includes(line.costId)) : undefined;
    const approvedQuantity = booked && approved ? approvedLine?.quantity ?? approved.draft.travelers : undefined;
    const retained = booked ? approvedLine || previous?.line : undefined;
    const party = retained?.partyFare || group?.lines;
    const charges = party ? partyFareCharges(party) : mixedTransport && retained
      ? { amount: expenseTotal([retained]), base: retained, quantity: retained.quantity, extras: [], deposit: [] }
      : bookingOptionCharges(familyPending ? { ...option, price: null } : option, draft.travelers, booked ? { quantity: approvedQuantity ?? previous?.line.quantity } : undefined);
    const pendingTicket = booking.category === 'ticket' && !booked && charges.amount === null &&
      !previous && plan.days?.some(d=>d.items.some(i=>i.category==='sight' && i.bookingId===booking.id));
    if (charges.amount === null && !rejected && !pendingTicket) continue;
    const pendingLines = rows.flatMap(row => (row.unpricedItems || []).map(line => ({ row, line })));
    const namedPending = booking.category === 'ticket' ? pendingLines.filter(({ line }) =>
      !line.costId && matchesBaseLine(line.label, entry) &&
      active.filter(candidate => matchesBaseLine(line.label, candidate)).length === 1) : [];
    const priorPending = pendingLines.find(({ line }) => !!line.costId && aliases.includes(line.costId))
      ?? (namedPending.length === 1 ? namedPending[0] : undefined);
    const literalAggregate = rows.filter(row => !row.items?.length && matchesBaseLine(row.category, entry) && active.filter(candidate => matchesBaseLine(row.category, candidate)).length === 1);
    const row = previous?.row ?? priorPending?.row ?? (literalAggregate.length === 1 ? literalAggregate[0] : compatibleRow(plan, entry, draft, active, charges));
    if (!row) {
      if (rejected) addDayCost(plan, entry, null);
      if (option.priceIssue === 'quote_conflict') checks.push({ severity: 'warning', code: 'booking_cost_ambiguous', scope: id, message: `${booking.title}的争议票价尚未从原分类小计中分离，费用归属和预算判断待核对。` });
      else if (!rejected && (categoryFor(entry) !== 'intercity' || draft.includeTransport)) checks.push({ severity: 'warning', code: 'booking_cost_ambiguous', scope: id, message: `${booking.title}尚未确认与旧预算小计的归属，费用明细待核对。` });
      continue;
    }
    const extraRecords = option.extras || [];
    const oldExtras = lines.filter(({ row: lineRow, line }) => ownsExtraId(entry, line.costId, declaredIds) || extraRecords.some(extra => extraLineMatches(line, extra, lineRow, row, entry, active)));
    if (differingLinesWithSameId(oldExtras)) {
      if (rejected) addDayCost(plan, entry, null);
      checks.push({ severity: 'warning', code: 'booking_cost_ambiguous', scope: id, message: `${booking.title}的附加费编号对应多项记录，原费用保留供核对。` });
      continue;
    }
    const label = previous?.line.label || priorPending?.line.label || `${booking.title} / ${option.name}`;
    const priced: ExpenseLine[] = charges.base ? [{ ...charges.base, costId: id, label, basis: charges.base.basis ?? previous?.line.basis }, ...charges.extras.map(extra => ({ ...extra, label: `${booking.title} / ${extra.label}`, costId: extra.costId?.trim() ? extra.costId : extraId(entry, extra) }))] : [];
    const remove = new Set([...matches, ...oldExtras].map(match => match.line));
    const available = 30 - (row.items || []).filter(line => !remove.has(line)).length;
    if (priced.length > available) {
      checks.push({ severity: 'warning', code: 'booking_cost_ambiguous', scope: id, message: `${booking.title}的费用分类已到明细上限，已保留原预算记录供核对。` });
      continue;
    }
    option.costId = id;
    for (const affected of new Set([row, ...matches.map(match => match.row), ...oldExtras.map(match => match.row), ...(priorPending ? [priorPending.row] : [])])) {
      const hadPending = affected === priorPending?.row || !!affected.unpricedItems?.some(item => !!item.costId && aliases.includes(item.costId));
      affected.items = affected.items?.filter(line => !remove.has(line)) ?? [];
      if (hadPending) {
        affected.unpricedItems = affected.unpricedItems?.filter(item => item !== priorPending?.line && (!item.costId || !aliases.includes(item.costId)));
        affected.incomplete = !!affected.unpricedItems?.length;
      }
      if (affected === row) {
        affected.items.push(...priced);
        if (rejected || pendingTicket) {
          const pending = affected.unpricedItems ?? [];
          if (pending.length < 30) affected.unpricedItems = [...pending, { costId: id, label, quantity: charges.quantity ?? previous?.line.quantity ?? priorPending?.line.quantity ?? 1 }];
          affected.incomplete = true;
        }
      }
      affected.amount = affected.incomplete || affected.unpricedItems?.length ? null : expenseTotal(affected.items);
    }
    addDayCost(plan, entry, rejected ? null : charges.amount);
  }

  plan.budget = plan.budget.map(row => budgetRowSchema.parse(row));
  for (const allocation of plan.budgetStrategy?.allocations || []) {
    allocation.selected = Math.round(plan.budget.filter(row => budgetCategory(row.category) === allocation.category).reduce((total, row) => total + budgetKnownAmount(row), 0) * 100) / 100;
    allocation.remaining = Math.round((allocation.target - allocation.selected) * 100) / 100;
  }
  return checks;
}
