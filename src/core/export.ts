import { budgetKnownAmount, type SavedTrip } from './types';
import { totalBudget } from './validation';
import { routeLabel } from './trip-route';
import { selectedHotel, hotelCandidates, hotelPropertyName, hotelCancellationText } from './hotels';
import { segmentChoice } from './lodging';
import { nightsBetween } from './dates';
import { bookingCostProjection } from './booking-ledger';
import { ledgerEntryLabels, paymentBudgetProjection } from './booking-payments';
import { tripBudgetOverview } from './trip-budget';
import { bookingRuleChecks, bookingRuleGroups, bookingRuleLabels, bookingRuleObservationLabels, bookingRuleScope, bookingRuleStateLabels, bookingRuleText } from './booking-rule-evidence';
import { hotelQuoteChecks, hotelQuoteConcerns } from './hotel-quotes';
import { transportModeLabels } from './transport-mode';
import { flightDepartureTimes, flightProcedures } from './flight-procedures';
import { flightDisplayClocks } from './flight-clock';
import { flightTransferText } from './flight-connection';
import { flightSegmentText, transportServiceLabel, transportTimetable } from './transport-service';
import { transportTimingChecks } from './transport-timing';
import { checkMobility, isMobilityCheck, mobilityRequirements } from './mobility';
import { bookingFareChecks, bookingFareConcerns, currentTicketPrice, fareIssueText, withoutUnsettledFareCosts } from './booking-fares';
import { checkNightCoverage, nightCoverage, nightSummary } from './night-coverage';
import { splitWeatherNotes, tripWeatherRows, weatherPreparation, weatherPublishedAt, weatherRowText } from './weather-evidence';
import { hotelPartyLabel, hotelOccupancy, hotelRoomOccupancyLabel } from './travel-party';
import { dietRequirements, mealDietChecks } from './meal-diet';

export function tripMarkdown(trip: SavedTrip): string {
  const { draft } = trip;
  const { plan } = withoutUnsettledFareCosts(trip);
  const amount = (value: number | null) => value === null ? '未获取' : `¥${value}`;
  const cash = paymentBudgetProjection(trip);
  const budget = tripBudgetOverview(trip);
  const nights = nightCoverage(plan, draft);
  const nightIssues = new Set(checkNightCoverage(plan, draft).flatMap(check => check.scope ? [check.scope] : []));
  const fromMinor = (value: number) => amount(value / 100);
  const remaining = cash.remainingMinor === null ? '账目待核对' : cash.hasKnownForecast ? fromMinor(cash.remainingMinor) : '待估算';
  const inline = (value: string) => value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_!\[\]<>]/g, '\\$&');
  const weather = tripWeatherRows(trip);
  const preparation = weatherPreparation(weather);
  const notes = splitWeatherNotes(plan.tips);
  const diet = dietRequirements(draft);
  const ruleGroups = new Map(plan.bookings.map(booking => [booking.id, bookingRuleGroups(booking, trip.sources, { days: plan.days })]));
  const fareLines = plan.bookings.flatMap(booking => booking.options.flatMap((option, index) => bookingFareConcerns(trip, booking, index).flatMap(concern => [
    `- ${inline(booking.title)} · ${inline(option.name)} · ${concern.date} ${inline(concern.session)} · ${fareIssueText[concern.issue]}${concern.usageDates?.length ? ` · 当前安排 ${concern.usageDates.join('、')}` : ''}`,
    ...concern.entries.map(({ observation, status }) => `  - ${observation.amount} ${concern.currency} ${concern.basis === 'person' ? '/ 人' : '/ 份'} · ${status === 'superseded' ? '同一页面已有更新' : status === 'expired' ? '历史读取' : '近期读取'} · ${inline(observation.quote)} · ${inline(observation.source.title)} · ${observation.source.queriedAt}`),
  ])));
  const transportLines = plan.bookings.filter(booking => booking.category === 'transport').flatMap(booking => booking.options.flatMap(option => {
    if (!option.transportService) return [];
    const timetable = transportTimetable(trip.sources, option);
    if (!timetable) return [`- ${inline(option.name)} · 班次原文待核对`];
    const { service, source, fresh, conflicted } = timetable, { departure, arrival } = service;
    const clocks = flightDisplayClocks(service);
    const flight = service.mode === 'air' && !conflicted && flightProcedures(trip.sources, option, service);
    const times = flight && !('gap' in flight) && flightDepartureTimes(service, flight);
    return [
      `- ${service.segments ? '联程航班' : transportModeLabels[service.mode]} ${transportServiceLabel(service)} · ${inline(service.fareClass)}${service.segments ? '' : ` · ${inline(service.operator || '运营方待核对')}`} · ${option.selected ? '当前安排' : '备选'}`,
      `  - ${departure.date} ${departure.time}${clocks ? `（${clocks.departure}）` : ''} ${inline(departure.station)} → ${arrival.date} ${arrival.time}${clocks ? `（${clocks.arrival}）` : ''} ${inline(arrival.station)}${clocks ? ` · ${service.segments ? '全程含中转' : '计划飞行'} ${clocks.duration} 分钟` : ''}${conflicted ? ' · 当地时区原文冲突' : fresh ? '' : ' · 历史时刻待复核'}`,
      ...(service.segments?.map(leg => `  - ${inline(flightSegmentText(leg))}`) || []),
      ...(flight && !('gap' in flight) && flight.transfer ? [`  - ${flightTransferText(flight.transfer)}`] : []),
      `  - ${inline(service.quote)} · ${inline(source.title)} · ${source.queriedAt}`,
      ...(times ? [`  - 建议 ${times.arrivalBy} 前到达航站楼 · 柜台值机 ${times.checkInBy} 截止 · 登机 ${times.boardBy} 截止`] : []),
      ...(flight ? 'gap' in flight ? [`  - ${inline(flight.gap)}`] : flight.evidence.map(({ source, quote }) => `  - ${inline(quote)} · ${inline(source.title)} · ${source.queriedAt}`) : []),
    ];
  }));
  const ruleText = (booking: typeof plan.bookings[number], kind: Parameters<typeof bookingRuleText>[1], fallback: string, index?: number) =>
    bookingRuleText(ruleGroups.get(booking.id) || [], kind, fallback, index);
  const ruleLines = plan.bookings.flatMap(booking => (ruleGroups.get(booking.id) || []).flatMap(group => [
    `- ${booking.title} · ${bookingRuleLabels[group.kind]} · ${bookingRuleScope(booking, group)} · ${bookingRuleStateLabels[group.state]}`,
    ...group.entries.map(({ rule, source, state }) => `  - ${bookingRuleObservationLabels[state]} · ${inline(rule.quote)} · ${source ? inline(source.title) : rule.sourceId} · ${rule.checkedAt}`),
  ]));
  const hotelQuotes = hotelCandidates(trip).flatMap(candidate => hotelQuoteConcerns(trip, candidate).flatMap(({ query, issue, offers, sampleRoom }) => [
    `- ${hotelPropertyName(candidate)} · ${candidate.option.name} · ${sampleRoom ? `估算样本 ${sampleRoom} · ` : ''}${query.checkIn} 至 ${query.checkOut} · ${query.adults} 人 ${query.rooms} 间 · ${issue}`,
    ...offers.map(offer => `  - ${inline(offer.quote)} · ${inline(offer.source.title)} · ${offer.source.queriedAt}`),
  ]));
  const units = { room_night: '/间/晚', bed_night: '/人/晚（床位）', person: '/人', total: '/本次住宿', unknown: '（口径未明）' };
  const bookingCosts = (booking: typeof plan.bookings[number], option: typeof plan.bookings[number]['options'][number]) => {
    if (booking.category === 'hotel') return [];
    const cost = bookingCostProjection(trip, booking, option);
    return [
      `全部适用人数预计合计：${amount(cost.amount)}`,
      ...(cost.base?.partyFare || []).map(line => `- ${line.label}：${amount(line.unitPrice)} × ${line.quantity} · ${inline(line.quote)}`),
      ...cost.extras.map(fee => `- 已计附加费 ${fee.label}：${amount(fee.unitPrice)} × ${fee.quantity}`),
      ...cost.deposit.map(fee => `- 可退押金 ${fee.label}：${amount(fee.unitPrice)} × ${fee.quantity}，单列资金占用`),
    ];
  };
  const ticketPriceLine = (booking: typeof plan.bookings[number], option: typeof plan.bookings[number]['options'][number]) => {
    const current = currentTicketPrice(trip, booking, option);
    const unit = booking.category !== 'hotel' && current.priceBasis === 'total' ? '/次' : units[current.priceBasis];
    const basis = { page: '页面参考价', estimate: '规划估算', unknown: '尚无估算' }[current.priceType];
    return [`价格：${amount(current.price)}${unit}（${basis}）；适用范围：${current.appliesTo || '未确认'}`,
      ...bookingCosts(booking, option), current.priceText ? `页面价格说明：${current.priceText}` : ''];
  };
  const lodging = selectedHotel(trip);
  const stayLines = plan.stay.segments?.length ? plan.stay.segments.map(segment => {
    const choice = segmentChoice(plan, segment, draft), nights = nightsBetween(segment.checkIn, segment.checkOut);
    return `- ${segment.city} ${segment.checkIn} 至 ${segment.checkOut}（${nights}晚）：${choice ? `${choice.booking.title} · ${choice.option.name}；${amount(choice.option.price)}${units[choice.option.priceBasis]}；${hotelCancellationText(choice.option)}；金额及一次性附加费按费用预算中的住宿账本合计` : '尚未选定酒店或房型，费用未完整估算'}。`;
  }) : [`${plan.stay.area}：${plan.stay.reason}。`, lodging ? `${hotelPropertyName(lodging)} · ${lodging.option.name}：${amount(lodging.option.price)}${units[lodging.option.priceBasis]}；全部同行人住宿预计 ${amount(lodging.total)}。` : `每晚每间参考 ${amount(plan.stay.nightlyBudget)}。`];
  const decisions = [...new Map([...(plan.hotelDecisions || []), ...(plan.hotelDecision ? [plan.hotelDecision] : [])].map(decision => [decision.segmentKey || 'legacy', decision])).values()];
  return [`# ${plan.title}`, '', plan.summary, '',
    `${routeLabel(draft)} · ${draft.startDate} 至 ${draft.endDate} · ${hotelPartyLabel(hotelOccupancy(draft))}`,
    ...(draft.roomAssignments ? [hotelRoomOccupancyLabel(hotelOccupancy(draft))].filter(Boolean) : []),
    ...(diet.length ? [`饮食要求 · ${diet.map(rule => `${{ allergy: '过敏原', avoid: '必须避开', vegetarian: '饮食方式', vegan: '饮食方式' }[rule.kind]} ${inline(rule.label)}`).join('、')}`] : []),
    ...mobilityRequirements(draft),
    budget.hard
      ? `预算硬上限 ${amount(budget.ceiling)} / ${budget.unknownCosts ? '已知支出下限' : '全程预计支出'} ${budget.hasKnownAmount ? amount(budget.amount) : '待估算'}${budget.gap > 0 ? `，${budget.unknownCosts ? '至少' : ''}超出 ${amount(budget.gap)}` : budget.unknownCosts ? '，是否符合上限待核' : ''}`
      : `目标预算 ¥${totalBudget(draft)} / ${budget.unknownCosts ? '已估算部分' : '预计总费用'} ¥${budget.amount}（全部同行人，包含参考价、规划估算与机动预留${budget.unknownCosts ? '；仍有待核费用，无法判断全程费用' : ''}）`,
    `住宿预期预算：${draft.hotelNightlyBudget == null ? '按总预算自动安排' : `¥${draft.hotelNightlyBudget}/间/晚（包含在旅行总预算内）`}；每晚 ${draft.roomCount ?? Math.ceil(draft.travelers / 2)} 间。`,
    trip.kind === 'demo' ? '**示例方案，未查询实时信息。**' : `生成于 ${trip.createdAt}。动态信息请预订前核实。`, '',
    ...(trip.lastAdjustment ? ['## 最近一次调整', '', trip.lastAdjustment.title, `状态：${{ applied: '已落实', partial: '部分变化，仍待完成', unchanged: '未落实' }[trip.lastAdjustment.status]}；参考总额 ${amount(trip.lastAdjustment.beforeTotal)} → ${amount(trip.lastAdjustment.afterTotal)}`, ...trip.lastAdjustment.changes.map(change => `- ${change}`), ...trip.lastAdjustment.issues.map(issue => `- 待完成：${issue}`), ''] : []),
    ...plan.days.flatMap(day => [`## ${day.date} · ${day.theme}`, '', ...day.items.flatMap(item => [`### ${item.start}–${item.end} ${item.title}`, item.description, `地点：${item.location}；交通：${item.transport || '见行程'}；${item.costIncludedAt ? `费用已计入 ${item.costIncludedAt} 的关联安排` : `参考费用 ${amount(item.cost)}`}`, ''])]),
    ...(nights.length ? ['## 逐夜安排', '', ...nights.map(night =>
      `- ${night.date} · ${inline(nightSummary(plan, night))}${nightIssues.has(night.date) ? ' · 需核对' : ''}`), ''] : []),
    '## 费用预算', '', ...plan.budget.flatMap(item => [
      `- ${item.category}：${item.amount === null ? `${amount(budgetKnownAmount(item))} + 缺少估算` : amount(item.amount)}。${item.note}`,
      ...(item.items || []).map(line => `  - ${line.label}：${amount(line.unitPrice)} × ${line.quantity}${line.priceType ? `（${line.priceType === 'estimate' ? '规划估算' : '参考价格'}）` : ''}${line.basis ? `；依据：${line.basis}` : ''}`),
      ...(item.unpricedItems || []).map(line => `  - 尚无估算依据：${line.label} × ${line.quantity}`),
      ...(item.quoteChecks || []).map(check => `  - 报价与库存核查：${check}`),
    ]), '',
    '## 已付与预计支出', '',
    `- 已记录实付：${cash.paidMinor ? fromMinor(cash.paidMinor) : '未记录'}`,
    ...(cash.refundMinor ? [`- 已到账退款：${fromMinor(cash.refundMinor)}`, `- 净实付：${fromMinor(cash.netMinor)}`] : []),
    ...(cash.appliedCreditMinor ? [`- 已计入预算的费用冲减：${fromMinor(cash.appliedCreditMinor)}`] : []),
    `- 预计待支出${cash.hasMissingForecast ? '（已估部分）' : ''}：${remaining}`,
    `- 可退押金的预计资金占用：${cash.estimatedDepositsMinor ? fromMinor(cash.estimatedDepositsMinor) : '暂无金额记录'}`,
    ...((cash.paidMinor || cash.appliedCreditMinor) && cash.projectedKnownMinor !== null ? [`- 预算内净实付与已估待支出合计：${fromMinor(cash.projectedKnownMinor)}`] : []),
    ...(cash.outsideMinor ? [`- 预算外交通净实付：${fromMinor(cash.outsideMinor)}`] : []),
    ...(cash.contingencyMinor ? [`- 机动预留：${fromMinor(cash.contingencyMinor)}`] : []),
    ...(cash.unrecordedBooked ? [`- ${cash.unrecordedBooked} 项已订项目尚未记录实付`] : []),
    ...(trip.bookingPayments || []).flatMap(payment => [
      `  - ${payment.title}${payment.amountMinor ? `：实付 ${fromMinor(payment.amountMinor)}，记录于 ${payment.recordedAt}` : '：尚未记录付款'}${cash.unresolved.some(record => record.key === payment.key) ? '，预算归属待核对' : ''}`,
      ...(payment.entries || []).map(entry => `    - ${ledgerEntryLabels[entry.kind]} ${fromMinor(entry.amountMinor)} · ${inline(entry.basis)} · ${entry.recordedAt}${entry.kind === 'credit' && cash.unappliedCredits.some(record => record.key === payment.key) ? ' · 冲减待核对' : ''}`),
    ]), '',
    ...(plan.budgetStrategy ? ['## 预算分配与选择依据', '', `总预算 ${amount(plan.budgetStrategy.target)}，机动 ${amount(plan.budgetStrategy.buffer)}，可用 ${amount(plan.budgetStrategy.available)}；${plan.budgetStrategy.rooms}间×${plan.budgetStrategy.nights}晚。`, ...plan.budgetStrategy.allocations.map(item => `- ${item.label}：初始额度 ${amount(item.initialTarget)} / 当前额度 ${amount(item.target)} / 方案参考费用 ${amount(item.selected)}。`), ...plan.budgetStrategy.assumptions.map(item => `- 假设：${item}`), ...plan.budgetStrategy.decisions.map(item => `- ${item.label}：${amount(item.amount)}。${item.reason}`), ''] : []),
    '## 住宿建议', '', ...stayLines, '',
    ...(hotelQuotes.length ? ['## 住宿报价待核对', '', ...hotelQuotes, ''] : []),
    ...decisions.flatMap(decision => ['## 酒店综合比较', '', ...(decision.segmentKey ? [`住宿段：${decision.segmentKey}`] : []), `状态：${{ recommended: '综合推荐', provisional: '暂定推荐', insufficient: '尚未完成', user_selected: '采用用户选择', stale: '原比较仅供参考' }[decision.status]}。${decision.reason}`, ...decision.comparisons.flatMap(comparison => [`- 候选 ${comparison.key}：${comparison.tradeoff}`, ...comparison.factors.map(factor => `  - ${{ price: '整体费用', location: '位置与接驳', room: '房型与人数', quality: '住宿质量', policy: '退改与入住', amenity: '设施' }[factor.dimension]}：${factor.assessment}；依据：${factor.factIds.map(id => decision.facts.find(fact => fact.id === id)?.sourceId || id).join('、') || '未取得'}`)]), ...decision.gaps.map(gap => `- 依据限制：${gap}`), '']),
    '## 预订清单', '', ...plan.bookings.flatMap(item => [`- [${trip.bookedIds.includes(item.id) ? 'x' : ' '}] ${item.title}（${item.priority === 'high' ? '优先安排' : '按需安排'}）`, `  ${ruleText(item, 'booking', item.strategy)}`, `  时间：${ruleText(item, 'time', item.when)}；渠道：${item.channel}${item.url ? ` ${item.url}` : ''}`, `  备选：${item.alternative}`]), '',
    ...(ruleLines.length ? ['## 订购规则依据', '', ...ruleLines, ''] : []),
    ...(fareLines.length ? ['## 票价待核对', '', ...fareLines, ''] : []),
    ...(transportLines.length ? ['## 班次时刻与站点', '', ...transportLines, ''] : []),
    '## 行李清单', '', ...plan.packing.map(item => `- [${trip.packedItems?.includes(item) ? 'x' : ' '}] ${item}`), '',
    ...(weather.length ? ['## 出行天气', '', ...weather.map(row => `- ${row.date}${row.city ? ` · ${inline(row.city)}` : ''} · ${weatherRowText(row)}${row.status === 'forecast' ? ` · ${weatherPublishedAt(row.issuedAt, row.provider)} · 资料 ${inline(row.sourceId)}` : ''}`), '', ...preparation.map(item => `- ${item}`), ''] : []),
    '## 出行提示', '', ...notes.general.map(item => `- ${item}`), '',
    ...(notes.archived.length ? ['### 原方案的天气备注', '', '早期规划记录，请以按日期核对的预报为准。', '', ...notes.archived.map(item => `- ${item}`), ''] : []),
    '## 具体订购候选', '', ...plan.bookings.flatMap(booking => booking.options.flatMap((option, index) => [`### ${option.name}`, option.detail, ...ticketPriceLine(booking, option), `退改：${ruleText(booking, 'cancellation', option.cancellation, index) || '未确认'}；条件：${ruleText(booking, 'conditions', option.conditions, index) || '未确认'}`, `网页：${option.url || '未取得'}；来源：${option.sourceIds.join('、') || '缺少依据'}`, option.evidence ? `网页原文：${option.evidence}` : '', ''])),
    '## 信息来源', '', ...(trip.sources.length ? trip.sources.map(source => `- ${source.id} ${source.title}：${source.url}（查询于 ${source.queriedAt}）`) : ['无实时查询来源。']), '',
    '## 校验与待确认', '', ...new Set([...trip.checks.filter(check => !isMobilityCheck(check) && !check.code?.startsWith('booking_rule_') && !check.code?.startsWith('diet_meal_') && check.code !== 'hotel_quote_review' && check.code !== 'booking_price_conflict'), ...mealDietChecks(plan, draft, trip.sources), ...bookingRuleChecks(trip), ...hotelQuoteChecks(trip), ...bookingFareChecks(trip), ...transportTimingChecks(trip), ...checkMobility(trip)].map(check => `- ${check.message}`)), '',
    '## 实际工具调用', '', ...(trip.research || []).map(event => `- ${event.startedAt} ${event.title}：${event.detail}（${event.status}）${event.result || ''}`), '',
  ].join('\n');
}
