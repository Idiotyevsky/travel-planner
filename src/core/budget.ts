import type { BudgetStrategy, SavedTrip, TravelPlan, TripDraft } from './types';
import { budgetKnownAmount, budgetRowSchema } from './types';
import { totalBudget, tripDates } from './validation';
import { routeLabel, visitRegions } from './trip-route';
import { overnightTransportNights } from './plan-consistency';
import { assignSegmentHotel, normalizeSegmentSelections, segmentLodgingLedger, hotelAtDate, stayScopeContains, lodgingOptionCharges, lodgingOptionTotal, lodgingDayAmount, type StaySegment } from './lodging';
import { bookingOptionCharges } from './booking-charges';
import { budgetCategories, budgetCategory, type BudgetCategory } from './budget-category';

export { budgetCategories, budgetCategory, type BudgetCategory } from './budget-category';
const labels = { intercity: '往返大交通', lodging: '住宿', food: '餐饮', tickets: '景区与体验', local: '市内交通' };
const cleanCity = (value: string) => value.trim().replace(/市$/, '');
type Overview = Pick<TravelPlan, 'budget' | 'bookings' | 'stay'>;

/** A local ledger constrains research and choices before the itinerary is written. */
export class BudgetController {
  strategy: BudgetStrategy;
  private units: Record<BudgetCategory, number>;
  private maxNights: number;
  private nightlyExpectation?: number;
  private lockedHotelNights = false;
  constructor(private draft: TripDraft) {
    const target = totalBudget(draft), days = tripDates(draft).length, nights = Math.max(0, days - 1), rooms = draft.roomCount ?? Math.ceil(draft.travelers / 2);
    this.maxNights = nights;
    this.nightlyExpectation = typeof draft.hotelNightlyBudget === 'number' && Number.isFinite(draft.hotelNightlyBudget) && draft.hotelNightlyBudget > 0 ? draft.hotelNightlyBudget : undefined;
    const intercity = draft.includeTransport && visitRegions(draft).some(city => cleanCity(draft.origin) !== cleanCity(city));
    const buffer = Math.round(target * .08), available = Math.max(0, target - buffer);
    const weights: Record<BudgetCategory, number> = { intercity: intercity ? .28 : 0, lodging: nights ? .34 : 0, food: .24, tickets: draft.mustVisit ? .17 : .12, local: .08 };
    const weightTotal = Object.values(weights).reduce((sum, value) => sum + value, 0);
    this.units = { intercity: draft.travelers, lodging: Math.max(1, rooms * nights), food: draft.travelers * days, tickets: draft.travelers * days, local: draft.travelers };
    const allocations = budgetCategories.map(category => {
      const envelope = Math.floor(available * weights[category] / weightTotal);
      return { category, label: labels[category], initialTarget: envelope, target: envelope, selected: 0, remaining: envelope,
        unitLimit: this.perUnitLimit(category, envelope), unit: category === 'lodging' ? '元/间/晚' : category === 'food' || category === 'tickets' ? '元/人/天' : '元/人/全程' };
    });
    const food = allocations.find(allocation => allocation.category === 'food')!;
    food.target += available - allocations.reduce((sum, allocation) => sum + allocation.target, 0);
    food.initialTarget = food.target; food.remaining = food.target; food.unitLimit = Math.floor(food.target / this.units.food);
    if (nights && this.nightlyExpectation !== undefined) {
      const lodging = allocations.find(allocation => allocation.category === 'lodging')!;
      const otherTotal = available - lodging.target;
      // A higher room preference can use some flexibility, while keeping 60% of
      // every other category's initial share for meals, travel and experiences.
      const maximum = Math.floor((available - otherTotal * .6) * 100) / 100;
      lodging.target = Math.min(Math.round(this.nightlyExpectation * rooms * nights * 100) / 100, maximum);
      const flexible = allocations.filter(allocation => allocation.category !== 'lodging' && allocation.target > 0);
      let remaining = Math.round((available - lodging.target) * 100) / 100;
      const remainderTotal = remaining;
      for (const [index, allocation] of flexible.entries()) {
        const value = index === flexible.length - 1 ? remaining : Math.floor(remainderTotal * allocation.target / otherTotal * 100) / 100;
        allocation.target = value;
        remaining = Math.round((remaining - value) * 100) / 100;
      }
      for (const allocation of allocations) {
        allocation.initialTarget = allocation.target; allocation.remaining = allocation.target;
        allocation.unitLimit = this.perUnitLimit(allocation.category, allocation.target);
      }
    }
    const nightlyEstimate = /品质/.test(draft.hotel) ? 280 : /经济/.test(draft.hotel) ? 90 : 150;
    this.strategy = { target, buffer, available, nights, rooms, allocations, decisions: [],
      estimatedFloor: nightlyEstimate * rooms * nights + 35 * draft.travelers * days,
      assumptions: [`先预留约8%机动费用（¥${buffer}），分项额度可依据查到的成本调配。`, `${draft.roomCount ? '采用填写的房间数' : '暂按每2人一间'}，${rooms}间×${nights}晚；可在需求表修改房间数。`, '初始比例和基础成本是可调整的粗估，不是当地报价或最低可行价格；实际查询后更新。', intercity ? '先查往返交通及必去项目，再据此调整住宿和可选体验。' : '本次不重复计入跨城大交通。'] };
    if (draft.waypoints?.length) this.strategy.assumptions.push(`按顺序经过：${routeLabel(draft)}；各路段和各站共享本次总预算，不能为每站重复计入全程额度。`);
    if (this.nightlyExpectation !== undefined) {
      const lodging = allocations.find(allocation => allocation.category === 'lodging')!;
      this.strategy.assumptions.push(`住宿预期为每间每晚¥${this.nightlyExpectation}（计入分摊附加费），包含在全程预算内，并非额外预算；留空时才按全程预算自动安排。`);
      if (!nights) this.strategy.assumptions.push('本次当天往返，住宿预期保留在需求中，不分配住宿费用。');
      else if (lodging.target < this.nightlyExpectation * rooms * nights - .005) this.strategy.assumptions.push(`按住宿预期计算为¥${Math.round(this.nightlyExpectation * rooms * nights * 100) / 100}；为保留交通、餐饮等基本份额，本轮暂分配住宿¥${lodging.target}，按每间每晚约¥${lodging.unitLimit}查询。原住宿预期不变，查询后可在全程预算内调配，不能直接提高总预算。`);
    }
  }

  private perUnitLimit(category: BudgetCategory, target: number) {
    const perUnit = target / this.units[category], cents = perUnit * 100;
    // Room rates are compared in yuan to two decimals. Only compensate for
    // floating point error at a whole-cent boundary before rounding down.
    const limit = category === 'lodging' ? Math.floor(cents + Number.EPSILON * Math.max(1, Math.abs(cents)) * 4) / 100 : Math.floor(perUnit);
    return category === 'lodging' && this.nightlyExpectation !== undefined ? Math.min(limit, this.nightlyExpectation) : limit;
  }

  evaluate(category: BudgetCategory, amount: number, label: string, commit = false) {
    const allocation = this.strategy.allocations.find(item => item.category === category)!;
    const other = this.strategy.allocations.filter(item => item.category !== category).reduce((sum, item) => sum + item.selected, 0);
    const remaining = this.strategy.available - other - amount;
    const expectedTotal = category === 'lodging' && this.nightlyExpectation !== undefined ? this.nightlyExpectation * this.strategy.rooms * this.strategy.nights : undefined;
    const withinExpected = expectedTotal === undefined || amount <= expectedTotal + .005;
    const accepted = amount <= allocation.target + .005 && remaining >= -.005 && withinExpected;
    const costReason = amount <= allocation.target + .005 && remaining >= -.005 ? `在${allocation.label}额度¥${allocation.target}内，保留其他分类额度和机动费用。` : `超出${allocation.label}当前可承担额度¥${Math.round(Math.max(0, amount - allocation.target, -remaining) * 100) / 100}；先找更低成本候选或调用调配工具，不能直接当作预算可行的选择。`;
    const reason = withinExpected ? costReason : `${costReason}含附加费后超出住宿预期每间每晚¥${this.nightlyExpectation}，全程住宿比预期多¥${Math.round((amount - expectedTotal!) * 100) / 100}；保留真实报价并继续比较，不能自动放宽原预期。`;
    if (commit) {
      this.strategy.decisions.push({ category, label, amount, accepted, reason });
      if (accepted) { allocation.selected = amount; allocation.remaining = allocation.target - amount; }
    }
    return { accepted, reason, categoryTarget: allocation.target, proposedCategoryTotal: amount, remainingAfterChoice: remaining, otherSelected: other, bufferReserved: this.strategy.buffer };
  }

  reallocate(targets: Partial<Record<BudgetCategory, number>>, reason: string) {
    const proposed = this.strategy.allocations.map(item => ({ ...item, target: targets[item.category as BudgetCategory] ?? item.target }));
    const sum = proposed.reduce((value, item) => value + item.target, 0);
    if (sum > this.strategy.available + .005 || proposed.some(item => !Number.isFinite(item.target) || item.target < item.selected - .005 || item.target < 0)) return { accepted: false, reason: '调配不能超过可用总额、不能侵占已确认费用或机动费用；请同时减少其他分类的额度。', available: this.strategy.available, proposedTotal: sum };
    for (const item of proposed) { item.remaining = item.target - item.selected; item.unitLimit = this.strategy.nights === 0 && item.category === 'lodging' ? 0 : this.perUnitLimit(item.category as BudgetCategory, item.target); }
    this.strategy.allocations = proposed;
    this.strategy.decisions.push({ category: 'reallocation', label: '根据调查重新分配额度', amount: sum, accepted: true, reason });
    return { accepted: true, reason, allocations: proposed, bufferReserved: this.strategy.buffer };
  }

  reserveBooked(previous?: SavedTrip, protectedIds = previous?.bookedIds ?? []) {
    this.lockedHotelNights ||= !!previous?.plan.bookings.some(booking => booking.category === 'hotel' && protectedIds.includes(booking.id));
    for (const booking of previous?.plan.bookings.filter(item => protectedIds.includes(item.id)) || []) {
      const label = `${previous!.bookedIds.includes(booking.id) ? '已订' : '保留'}：${booking.title}`;
      if (booking.category === 'hotel' && previous!.plan.stay.segments?.length) {
        const ledger = segmentLodgingLedger(previous!.plan, previous!.draft, booking.id);
        const allocation = this.strategy.allocations.find(item => item.category === 'lodging')!;
        allocation.selected += ledger.knownAmount;
        this.strategy.decisions.push({ category: 'lodging', label, amount: ledger.knownAmount, accepted: !ledger.incomplete, reason: ledger.incomplete ? '按对应住宿段保留已知费用；部分已订金额未知，不视为零费用或重新估价。' : '仅按此酒店实际入住日期段预留已订费用，不重复计算全程晚数。' });
        if (ledger.incomplete) this.strategy.assumptions.push(`${booking.title}的部分已订费用未知，已知小计不代表完整固定成本。`);
        continue;
      }
      const options = booking.options.filter(option => option.selected);
      const option = options[0] || (booking.options.length === 1 ? booking.options[0] : undefined);
      if (!option || option.price === null || option.priceBasis === 'unknown') continue;
      const category = booking.category === 'hotel' ? 'lodging' : booking.category === 'ticket' ? 'tickets' : 'intercity';
      const bookedNights = previous!.plan.stay.nights ?? previous!.plan.budgetStrategy?.nights ?? this.strategy.nights;
      const bookedRooms = previous!.draft.roomCount ?? previous!.plan.budgetStrategy?.rooms ?? this.strategy.rooms;
      const bound = option.costId ? previous!.plan.budget.flatMap(row => row.items || []).find(line => line.costId === option.costId) : undefined;
      const amount = booking.category === 'hotel'
        ? lodgingOptionTotal(option, { ...previous!.draft, roomCount: bookedRooms }, bookedNights)
        : bookingOptionCharges(option, previous!.draft.travelers, { quantity: bound?.quantity }).amount;
      if (amount === null) continue;
      const allocation = this.strategy.allocations.find(item => item.category === category)!;
      allocation.selected += amount;
      this.strategy.decisions.push({ category, label, amount, accepted: true, reason: '先保留既有约束对应的费用，再给其他部分分配额度。' });
    }
    const fixed = this.strategy.allocations.reduce((sum, item) => sum + item.selected, 0);
    if (!fixed) return;
    const flexible = this.strategy.allocations.filter(item => !item.selected), weight = flexible.reduce((sum, item) => sum + item.target, 0);
    if (fixed <= this.strategy.available && weight) {
      let remaining = this.strategy.available - fixed;
      for (const item of this.strategy.allocations.filter(item => item.selected)) item.target = item.selected;
      for (const [index, item] of flexible.entries()) {
        const value = index === flexible.length - 1 ? remaining : Math.floor((this.strategy.available - fixed) * item.target / weight);
        item.target = value; remaining -= value;
      }
    }
    for (const item of this.strategy.allocations) { item.remaining = item.target - item.selected; item.unitLimit = this.strategy.nights === 0 && item.category === 'lodging' ? 0 : this.perUnitLimit(item.category as BudgetCategory, item.target); }
  }

  /** Apply an explicit proposal or an existing booking. Budget validation must
   * never replace the agent's multi-factor recommendation with the cheapest room. */
  chooseLodging(plan: Overview, bookedIds: string[] = []) {
    this.lockedHotelNights ||= plan.bookings.some(booking => booking.category === 'hotel' && bookedIds.includes(booking.id));
    this.useStayNights(plan);
    if (plan.stay.segments?.length) { normalizeSegmentSelections(plan); this.applySegmentLedger(plan); return; }
    if (!this.strategy.nights) {
      if (!plan.bookings.some(booking => booking.category === 'hotel' && bookedIds.includes(booking.id))) {
        plan.bookings.filter(booking => booking.category === 'hotel').forEach(booking => booking.options.forEach(option => { option.selected = false; }));
        plan.budget = plan.budget.filter(row => budgetCategory(row.category) !== 'lodging');
        plan.budget.push({ category: '住宿', amount: 0, items: [], note: '本方案无需酒店过夜；夜车或夜航不重复计算酒店费用。' });
      }
      return;
    }
    const candidates = plan.bookings.filter(booking => booking.category === 'hotel').flatMap(booking => booking.options.map(option => ({ booking, option })));
    if (!candidates.length) return;
    const locked = candidates.filter(candidate => bookedIds.includes(candidate.booking.id));
    if (plan.bookings.some(booking => booking.category === 'hotel' && bookedIds.includes(booking.id) && booking.options.length > 1 && !booking.options.some(option => option.selected))) return;
    if (plan.bookings.some(booking => booking.category === 'hotel' && bookedIds.includes(booking.id)) && !locked.length) return;
    const fixed = locked.filter(candidate => candidate.option.selected);
    const pool = fixed.length ? fixed : locked.length === 1 ? locked : candidates.filter(candidate => candidate.option.selected);
    if (pool.length !== 1) {
      this.strategy.decisions.push({ category: 'lodging', label: '等待明确住宿提案', amount: 0, accepted: false, reason: '没有唯一的住宿提案，保留候选交由Agent综合比较，不按最低房费代选。' });
      return;
    }
    const chosen = pool[0];
    const decision = this.applyLodging(plan, chosen.booking, chosen.option);
    if (!decision.accepted) this.strategy.decisions.push({ category: 'lodging', label: chosen.booking.title, amount: plan.budget.find(row => budgetCategory(row.category) === 'lodging')?.amount || 0, accepted: false, reason: `${locked.length ? '保留已有预订，不因新住宿预期或便宜候选自动替换。' : '保留Agent的暂选，预算缺口反馈给综合比较，不静默降级酒店。'}${decision.reason}` });
    return chosen;
  }

  applyLodging(plan: Overview, booking: TravelPlan['bookings'][number], option: TravelPlan['bookings'][number]['options'][number], preserveStayNights = false, segmentKey?: string) {
    this.useStayNights(preserveStayNights ? { stay: plan.stay } : plan);
    if (plan.stay.segments?.length) { assignSegmentHotel(plan, booking, booking.options.indexOf(option), segmentKey); return this.applySegmentLedger(plan); }
    for (const item of plan.bookings.filter(item => item.category === 'hotel')) for (const candidate of item.options) candidate.selected = candidate === option;
    const { base, extras, amount: total } = lodgingOptionCharges(option, this.draft, this.strategy.nights);
    const decision = total === null ? { accepted: false, reason: '候选费用尚未完整确认，不把未知价格当作免费。' } : this.evaluate('lodging', total, `${booking.title} / ${option.name}`, true);
    const hotelRows = plan.budget.filter(item => budgetCategory(item.category) === 'lodging');
    const row: TravelPlan['budget'][number] = hotelRows[0] || { category: '住宿', amount: null, note: '' };
    plan.budget = plan.budget.filter(item => budgetCategory(item.category) !== 'lodging' || item === row);
    if (!hotelRows.length) plan.budget.push(row);
    row.amount = total;
    delete row.incomplete; delete row.unpricedItems;
    row.items = base ? [...(base.quantity > 0 ? [{ ...base, label: `${booking.title} / ${option.name}`, basis: (option.priceType === 'estimate' ? option.detail || '规划房费估算，未作为实际报价确认' : '采用已读取页面参考价，指定入住日价格可能变化').slice(0, 1500) }] : []), ...extras] : [];
    row.quoteChecks = ['指定入住日期、房型、人数和退改条件的实际报价与房量'];
    const expectationNote = this.nightlyExpectation === undefined ? '' : `住宿预期¥${this.nightlyExpectation}/间/晚。${total !== null && total > this.nightlyExpectation * this.strategy.rooms * this.strategy.nights + .005 ? `含附加费的参考合计比住宿预期多¥${Math.round((total - this.nightlyExpectation * this.strategy.rooms * this.strategy.nights) * 100) / 100}，保留真实候选供取舍；原预期不变。` : ''}`;
    row.note = `当前选择：${booking.title} / ${option.name}；${option.priceBasis === 'bed_night' ? `${this.units.intercity}床位` : `${this.strategy.rooms}间`}×${this.strategy.nights}晚${base && extras.length ? '，另含'+extras.map(item => `${item.label}¥${item.unitPrice}×${item.quantity}`).join('、') : ''}，${total === null ? '尚无完整估算依据' : `预计合计¥${total}`}。${expectationNote}${option.priceType === 'page' ? '采用网页参考价，指定日期和房型的实际报价仍需核查。' : total === null ? '取得合理估算依据后补充金额。' : '房费估算已计入全程，指定日期实际报价仍需核查。'}其他酒店只作备选，不重复计入。`;
    plan.stay.nightlyBudget = option.priceBasis === 'room_night' ? option.price : null;
    plan.stay.area = option.comparison?.area || booking.title;
    plan.stay.reason = `采用${booking.title} / ${option.name}。${decision.reason}`;
    return decision;
  }

  private applySegmentLedger(plan: Overview) {
    const ledger = segmentLodgingLedger(plan, this.draft);
    plan.budget = plan.budget.filter(row => budgetCategory(row.category) !== 'lodging');
    plan.budget.push({ category: '住宿', ...ledger, quoteChecks: ['分别核查各入住日期段的房型、人数与退改条件'], note: '按各住宿日期段的实际酒店累计；未选定或缺少估算的日期段单列，其他城市的住宿不会被替换。' });
    plan.stay.nightlyBudget = null;
    return ledger.amount === null ? { accepted: false, reason: '部分住宿日期段仍缺少明确选择或估算，已有分段费用保留。' } : this.evaluate('lodging', ledger.amount, '各日期段住宿合计', true);
  }

  deferLodging(plan: Overview) {
    if (plan.stay.segments?.length) return this.applySegmentLedger(plan);
    plan.budget = plan.budget.filter(row => budgetCategory(row.category) !== 'lodging');
    plan.budget.push({ category: '住宿', amount: null, note: '住宿尚未选定，房费待核对。' });
    plan.stay.nightlyBudget = null;
    plan.stay.area = '住宿地点待定';
    plan.stay.reason = '住宿候选仍需核对。';
  }

  reconcile(plan: Overview) {
    for (const allocation of this.strategy.allocations) {
      allocation.selected = plan.budget.filter(item => budgetCategory(item.category) === allocation.category).reduce((sum, item) => sum + budgetKnownAmount(item), 0);
      allocation.remaining = allocation.target - allocation.selected;
    }
  }

  normalizeCosts(plan: Overview) {
    plan.budget = plan.budget.map(row => budgetRowSchema.parse(row));
    plan.budget = plan.budget.filter(row => !/机动|应急|备用金|缓冲/.test(row.category));
    plan.budget.push({ category: '机动预留', amount: this.strategy.buffer, note: '程序统一预留，不重复计入其他分类。未发生的机动支出不代表实际消费。' });
  }

  useStayNights(plan: Pick<TravelPlan, 'stay'> & Partial<Pick<TravelPlan, 'days' | 'bookings'>>) {
    const travelNights = !this.lockedHotelNights && plan.days?.length === this.maxNights + 1 ? overnightTransportNights({ days: plan.days, bookings: plan.bookings }).length : 0;
    const upper = Math.max(0, this.maxNights - travelNights);
    const nights = plan.stay.nights === undefined ? travelNights ? upper : undefined : Math.min(plan.stay.nights, upper);
    if (nights === undefined) return;
    plan.stay.nights = nights;
    const changed = nights !== this.strategy.nights;
    this.strategy.nights = nights;
    this.units.lodging = Math.max(1, this.strategy.rooms * nights);
    const lodging = this.strategy.allocations.find(item => item.category === 'lodging')!;
    lodging.unitLimit = nights ? this.perUnitLimit('lodging', lodging.target) : 0;
    if (!changed) return;
    this.strategy.assumptions = this.strategy.assumptions.filter(item => !item.startsWith('方案实际住宿'));
    this.strategy.assumptions.push(`方案实际住宿${nights}晚；车上过夜和回家后的夜晚不计作酒店住宿。`);
  }

  bindLodging(plan: TravelPlan, scopes?: StaySegment[]) {
    if (plan.stay.segments?.length) {
      const chargedExtras = new Set<string>();
      for (const day of plan.days) {
        let charged = false;
        for (const item of day.items.filter(item => item.category === 'hotel')) {
          if (scopes && !stayScopeContains(scopes, day.date, item.title)) continue;
          const checkout = /退房|离店|取.*行李|拿.*行李/.test(item.title), luggage = /寄存|存.*行李|取.*行李|拿.*行李/.test(item.title);
          const choice = hotelAtDate(plan, day.date, checkout, this.draft); if (!choice) continue;
          const { booking, option } = choice;
          const segment = plan.stay.segments.find(value => value.checkIn <= day.date && day.date < value.checkOut);
          const chargeKey = `${booking.id}:${segment?.checkIn}:${segment?.checkOut}`;
          const purpose = /退房|离店/.test(item.title) ? '退房' : luggage ? /寄存|存.*行李/.test(item.title) ? '寄存行李' : '取行李' : /返回|回.*休息/.test(item.title) ? '返回酒店休息' : '住宿';
          item.title = `${purpose} · ${booking.title}`; item.location = booking.title; item.bookingId = booking.id;
          item.description = `${booking.title} / ${option.name}。${option.detail}。${option.appliesTo || '采用规划估算；指定日期实际报价仍需核实。'}`;
          item.sourceIds = [...new Set([...booking.sourceIds, ...option.sourceIds])];
          const charge = !checkout && !luggage && !charged;
          item.cost = charge ? lodgingDayAmount(option, this.draft, !chargedExtras.has(chargeKey)) : 0;
          if (charge) { charged = true; chargedExtras.add(chargeKey); }
        }
      }
      return;
    }
    const booking = plan.bookings.find(item => item.category === 'hotel' && item.options.some(option => option.selected));
    const option = booking?.options.find(option => option.selected);
    if (!booking || !option) return;
    let chargedNights = 0;
    for (const day of plan.days) {
      let charged = false;
      for (const item of day.items.filter(item => item.category === 'hotel')) {
        const checkout = /退房/.test(item.title);
        const luggage = /取.*行李|拿.*行李|寄存|存.*行李/.test(item.title);
        const purpose = checkout ? '退房' : luggage ? /寄存|存.*行李/.test(item.title) ? '寄存行李' : '取行李' : /返回|回.*休息/.test(item.title) ? '返回酒店休息' : '住宿';
        item.title = `${purpose} · ${booking.title}`;
        item.location = booking.title;
        item.description = `本方案采用${booking.title} / ${option.name}。${option.detail}。适用范围：${option.appliesTo || '指定日期报价待确认'}。${option.priceType === 'estimate' ? '房费为估算，需核价。' : '房费为网页展示价，需核对入住日。'}`;
        item.sourceIds = [...new Set([...booking.sourceIds, ...option.sourceIds])];
        const charge = !checkout && !luggage && chargedNights < this.strategy.nights && !charged;
        item.cost = charge ? lodgingDayAmount(option, this.draft, chargedNights === 0) : 0;
        if (charge) { charged = true; chargedNights++; }
      }
    }
  }

  sync(plan: TravelPlan) { this.reconcile(plan); plan.budgetStrategy = structuredClone(this.strategy); }

  searchLimits() {
    this.units.lodging = Math.max(1, this.strategy.rooms * this.strategy.nights);
    const lodging = this.strategy.allocations.find(item => item.category === 'lodging')!;
    lodging.unitLimit = this.strategy.nights ? this.perUnitLimit('lodging', lodging.target) : 0;
    return Object.fromEntries(this.strategy.allocations.map(item => [item.category, { total: item.target, unitLimit: item.unitLimit, unit: item.unit }]));
  }
}
