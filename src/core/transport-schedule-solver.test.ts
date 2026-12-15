import { describe, expect, it, vi } from 'vitest';
import { directionKey } from './directions';
import { scheduleDayBoundaries } from './schedule-boundaries';
import { hotelQueryUrl } from './hotel-quotes';
import { prepareTripMap } from './map-plan';
import { assertTransportSelectionReview, buildTransportSelectionProposal, transportConnectionQueries, transportSelectionGeography, transportSelectionKey } from './transport-schedule-solver';
import { solveFirstPlanSchedule } from './first-plan-solver';
import { transportTimetable, verifyTransportService } from './transport-service';
import { dayRouteStops, routeDirectionQuery, suggestedRouteMode } from './route-map';
import { bookingRuleAssociation } from './booking-rule-evidence';
import { bookingFareConcerns } from './booking-fares';
import { parseSavedTrip } from './storage';
import { tripMarkdown } from './export';
import { hotelAnchors } from './hotel-decision';
import { tripBudgetOverview } from './trip-budget';
import { bookingOptionSchema, type SavedTrip, type Settings } from './types';
import { checkRouteTimes, revalidateTrip } from './trip-validation';
import { checkPlan } from './validation';
import { activity, crossStationFixture, date, transportChoiceFixture as fixture } from './test-fixtures/transport-choice';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));

it('跨站改选需用新站的同方向接驳，采用时只更新实际班次、地点和对应费用', () => {
  const { trip, stations, selection, now } = crossStationFixture();
  const original = structuredClone(trip);
  expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('尚未定位');
  trip.sources[0].places!.push(...stations);
  const geography = transportSelectionGeography(trip, selection, now);
  expect(geography.missing.map(query => [query.from.name, query.to.name])).toEqual([['会合广场', '上海南站'], ['杭州西站', '会展中心']]);
  expect(() => buildTransportSelectionProposal(trip, selection, now)).toThrow('缺少近期同方向');
  for (const query of geography.missing) trip.directions![directionKey(query)] = {
    mode: query.mode, status: 'ready', queriedAt: new Date(now).toISOString(), distance: 850, duration: 1200,
    message: '', parts: [{ kind: 'walking', name: '测试新站接驳', path: [[query.from.longitude, query.from.latitude], [query.to.longitude, query.to.latitude]] }],
  };
  const next = buildTransportSelectionProposal(trip, selection, now);
  expect(next.plan.bookings[0]).toMatchObject({ title: '上海南站至杭州西站高铁', options: [expect.objectContaining({ selected: false }), expect.objectContaining({ selected: true })] });
  expect(next.plan.days[0].items[1]).toMatchObject({ location: '上海南站→杭州西站', title: '乘G103列车', start: '09:10', end: '10:10', cost: 120 });
  expect(next.plan.days[0].items[2]).toEqual(original.plan.days[0].items[2]);
  expect(next.plan.budget[1]).toEqual(original.plan.budget[1]);
  expect(trip.plan).toEqual(original.plan);
  expect(next.checks.some(check => check.code === 'route_time_service_pending' && check.message.includes('未对齐'))).toBe(false);
  expect(() => assertTransportSelectionReview(trip, next, selection)).not.toThrow();
  const limited = { ...trip, draft: { ...trip.draft, mobility: { maxWalkingMeters: 500 } } };
  expect(() => buildTransportSelectionProposal(limited, selection, now)).toThrow('步行距离');
});

it('跨站查询不替换已指定的车站、已有独立接驳或不同城市的终点', () => {
  const { trip, stations, selection, now } = crossStationFixture();
  const fixed = { ...trip, draft: { ...trip.draft, notes: '需要从上海虹桥站出发' } };
  expect(() => transportSelectionGeography(fixed, selection, now)).toThrow('已指定原车站');
  const feeder = structuredClone(trip);
  Object.assign(feeder.plan.days[0].items[0], { category: 'transport', location: '会合广场→上海虹桥站' });
  expect(() => transportSelectionGeography(feeder, selection, now)).toThrow('单独安排的接驳');
  trip.sources[0].places!.push(stations[0], { ...stations[1], city: '湖州市', adcode: '330502' });
  expect(() => transportSelectionGeography(trip, selection, now)).toThrow('不在同一');
});
function roadWaterFixture(mode: 'coach' | 'ferry') {
  const input = fixture(), { trip } = input;
  const ferry = mode === 'ferry', operator = ferry ? '试验水运公司' : '试验公路客运公司';
  const label = ferry ? '客运轮渡' : '公路客运', fareClass = ferry ? '普通舱' : '成人票';
  const from = ferry ? '上海试验码头' : '上海试验客运站', to = ferry ? '杭州试验码头' : '杭州试验客运中心';
  const booking = trip.plan.bookings[0];
  booking.title = `上海至杭州${label}`;
  trip.draft.origin = '上海';
  trip.draft.destination = '杭州';
  trip.sources[0].url = 'https://www.amap.com/';
  Object.assign(trip.sources[0].places![0], { name: from, type: ferry ? '港口码头' : '长途汽车站' });
  Object.assign(trip.sources[0].places![2], { name: to, type: ferry ? '港口码头' : '长途汽车站' });
  trip.sources[0].places!.push({ ...trip.sources[0].places![2], id: 'elsewhere', name: '无关候车站', type: '火车站' });
  function saveRow(index: number, update?: (quote: string) => string) {
    const option = booking.options[index], service = option.transportService!;
    const { departure, arrival } = service;
    const row = `${departure.date} ${label} 运营方：${service.operator} 班次 ${service.serviceId} ${from} ${departure.time} → ${departure.date === arrival.date ? '' : `${arrival.date} `}${to} ${arrival.time} ${option.name.split(' ')[1]} ¥${option.price} ${ferry ? '开船' : '发车'}前 15 分钟停止${ferry ? '登船' : '检票'}`;
    option.evidence = service.quote = update ? update(row) : row;
    trip.sources.find(source => source.id === service.sourceId)!.content = service.quote;
  }
  booking.options.forEach((option, index) => {
    const service = option.transportService!;
    Object.assign(service, { mode, operator, serviceId: index ? 'CK-103' : 'CK-101', fareClass });
    service.departure.station = from; service.arrival.station = to;
    option.name = `${service.serviceId} ${fareClass}`;
    delete option.costId;
    saveRow(index);
  });
  trip.plan.budget[0].items = [];
  Object.assign(trip.plan.days[0].items[1], { title: `乘CK-101${label}`, transport: label, transportMode: mode, location: `${from}→${to}` });
  input.saveCostAndRoutes();
  return { ...input, from, to, operator, saveRow };
}

describe('公路客运和轮渡', () => {
  it('同一客运班次的争议票价不参与换乘求解，其他日期的报价单独处理', () => {
    const { trip, now } = roadWaterFixture('coach'), booking = trip.plan.bookings[0];
    const target = trip.sources.find(source => source.id === booking.options[1].transportService!.sourceId)!;
    trip.sources.push({ ...target, id: 'other-day', url: 'https://carrier.example.test/other-day', content: target.content!.replace(date, '2026-12-10').replace('¥60', '¥75') });
    expect(bookingFareConcerns(trip, booking, 1, now)).toHaveLength(0);
    trip.sources.push({ ...target, id: 'other-fare', url: 'https://carrier.example.test/coach', content: target.content!.replace('¥60', '¥75') });
    expect(bookingFareConcerns(trip, booking, 1, now)[0].entries.map(entry => entry.observation.amount)).toEqual([60, 75]);
    const result = solveFirstPlanSchedule(trip, now);
    expect(result.plan).toEqual(trip.plan);
    expect(result.checks.at(-1)?.message).toContain('票价待重新核对');
  });

  it.each(['coach', 'ferry'] as const)('%s 的时刻、接驳、账单与日程使用同一班次', mode => {
    const { trip, now, from, to, operator } = roadWaterFixture(mode);
    const original = parseSavedTrip(trip);
    const { options } = original.plan.bookings[0];
    expect(original.schemaVersion).toBe(5);
    expect(verifyTransportService(trip, options[0], now)).toMatchObject({ amount: 200, service: { operator } });
    expect(hotelAnchors(original).map(anchor => anchor.name)).toEqual(expect.arrayContaining([from, to]));
    expect(hotelAnchors(original).map(anchor => anchor.name)).not.toContain('无关候车站');
    const stops = dayRouteStops(original, 0);
    const [departure, arrival] = [from, to].map(name => stops.find(stop => stop.name === name)!);
    expect(suggestedRouteMode(departure, arrival, '自驾', original)).toBe(mode);
    expect(routeDirectionQuery(original, departure, arrival, 'driving')).toBeUndefined();
    expect(transportConnectionQueries(original, now).map(query => [query.from.name, query.to.name, query.mode])).toEqual([
      ['会合广场', from, 'walking'], [to, '会展中心', 'walking'],
    ]);
    const result = solveFirstPlanSchedule(original, now);
    expect(result.plan.days[0].items[1]).toMatchObject({ start: '08:55', end: '09:55', cost: 120, transportMode: mode, optionIndex: 1 });
    expect(result.plan.days[0].items[1].title).toContain('CK-103');
    expect(tripBudgetOverview(result).amount).toBe(150);
    expect(tripMarkdown(result)).toContain(options[1].transportService!.quote);
    expect(result.plan.days[0].items[2]).toEqual(original.plan.days[0].items[2]);
    const selected = buildTransportSelectionProposal(original, { bookingId: 'outbound', serviceKey: transportSelectionKey(options[1].transportService!) }, now);
    expect(selected.plan.days[0].items[1]).toMatchObject({ transportMode: mode, cost: 120, optionIndex: 1 });
  });

  it('上下车站点未解析、时刻过期和仅有时刻的候选分别处理，错误日期页金额不入账', () => {
    const { trip, now, from, saveRow } = roadWaterFixture('coach'), booking = trip.plan.bookings[0];
    const option = booking.options[0], source = trip.sources.find(source => source.id === option.transportService!.sourceId)!;
    trip.sources[0].places = trip.sources[0].places!.filter(place => place.name !== from);
    expect(checkRouteTimes(trip, now)).toContainEqual(expect.objectContaining({ code: 'route_time_service_pending', message: expect.stringContaining('住宿待核对') }));
    expect(transportTimetable(trip.sources, option, now + 25 * 3600000)).toMatchObject({ fresh: false });
    saveRow(0, row => row.replace(' ¥100', ''));
    expect(transportTimetable(trip.sources, option, now)).toMatchObject({ fresh: true });
    expect(verifyTransportService(trip, option, now)).toHaveProperty('gap');
    const scheduleOnly = structuredClone(trip);
    scheduleOnly.plan.bookings[0].options[0].price = null;
    const pendingCost = revalidateTrip(scheduleOnly);
    expect(pendingCost.plan.days[0].items[1].cost).toBeNull();
    expect(pendingCost.plan.budget.find(row => row.category === '往返大交通')).toMatchObject({ amount: null, incomplete: true });
    saveRow(0, row => row.replace(date, '2026-12-10'));
    expect(transportTimetable(trip.sources, option, now)).toBeUndefined();
    const checked = revalidateTrip(structuredClone(trip));
    expect(checked.plan.bookings[0].options[0]).toMatchObject({ price: null, priceIssue: 'product_mismatch' });
    expect(bookingRuleAssociation(booking, { bookingId: booking.id, optionIndex: 0, kind: 'conditions', sourceId: source.id, quote: '班次 CK-103 成人票须提前检票。' }, source)).toBeUndefined();
  });

  it('未知停止检票时间或已有订单时保持原候选', () => {
    const { trip, now, saveRow } = roadWaterFixture('ferry');
    saveRow(1, row => row.replace('开船前 15 分钟停止登船', '建议提前登船'));
    const result = solveFirstPlanSchedule(trip, now);
    expect(result.plan).toEqual(trip.plan);
    expect(result.checks.at(-1)?.message).toContain('停止检票时间待核对');
    saveRow(1);
    trip.bookedIds.push(trip.plan.bookings[0].id);
    expect(solveFirstPlanSchedule(trip, now).plan).toEqual(trip.plan);
  });

  it('跨夜轮渡分日保存两端站点，错误日期不能复用相同班号配对', () => {
    const { trip, now, from, to, saveRow } = roadWaterFixture('ferry');
    const day = trip.plan.days[0], arrivalDate = '2026-12-09', option = trip.plan.bookings[0].options[0];
    trip.draft.endDate = arrivalDate;
    trip.plan.nightAssignments = [{ date, kind: 'transport', city: '在途', bookingId: 'outbound', note: '' }];
    const service = option.transportService!;
    service.departure.time = '22:50';
    service.arrival.date = arrivalDate; service.arrival.time = '04:40';
    saveRow(0);
    const item = { ...day.items[1], location: `${from}→${to}`, start: '22:20', end: '23:59' };
    day.city = '上海'; day.items = [item];
    trip.plan.days.push({ ...day, date: arrivalDate, city: '杭州', items: [{ ...item, title: `${item.title}到达`, start: '00:00', end: '04:55' }] });
    expect(dayRouteStops(trip, 0).map(stop => stop.name)).toEqual([from]);
    expect(dayRouteStops(trip, 1).map(stop => stop.name)).toEqual([to]);
    expect(scheduleDayBoundaries(trip, now)[0]).toMatchObject({ minimum: 0, queries: [] });
    expect(checkPlan(trip.plan, trip.draft).filter(check => check.code?.startsWith('night_'))).toEqual([]);
    const arriving = trip.plan.days[1].items[0];
    arriving.location = '另一处客运码头';
    expect(checkPlan(trip.plan, trip.draft)).toContainEqual(expect.objectContaining({
      code: 'night_transport_mismatch', scope: date, severity: 'error',
    }));
    arriving.location = item.location;
    service.departure.date = '2026-12-09'; service.arrival.date = '2026-12-10';
    saveRow(0);
    expect(scheduleDayBoundaries(trip, now)[0].check?.message).toContain('同一已选班次');
    expect(checkPlan(trip.plan, trip.draft)).toContainEqual(expect.objectContaining({
      code: 'night_transport_mismatch', scope: date, severity: 'error',
    }));
  });

  it.each(['shuttle', 'special_bus'] as const)('%s 的驾车参考不会用于证明接驳可行或超时', mode => {
    const { trip, now, from, to } = roadWaterFixture('coach');
    const day = trip.plan.days[0];
    trip.plan.bookings = [];
    day.items = [{ ...activity('专车安排', `${from}→${to}`, '09:00', '09:10', 'transport'), transportMode: mode }];
    const [departure, arrival] = dayRouteStops(trip, 0);
    expect(suggestedRouteMode(departure, arrival, '公共交通', trip)).toBe(mode);
    const road = routeDirectionQuery(trip, departure, arrival)!;
    expect(road.mode).toBe('driving');
    trip.directions = { [directionKey(road)]: { status: 'ready', mode: 'driving', queriedAt: new Date(now).toISOString(), duration: 3600, distance: 10000, message: '', parts: [] } };
    const checks = checkRouteTimes(trip, now);
    expect(checks.some(check => check.code === 'route_time_conflict')).toBe(false);
    expect(checks).toContainEqual(expect.objectContaining({ code: 'route_time_service_pending', message: expect.stringContaining('驾车耗时仅供参考') }));
  });
});

describe('首次行程跨城交通联选', () => {
  it('明确改用用户选定的班次，原计划预算充足时也生成局部草案', () => {
    const { trip, now } = fixture();
    trip.draft.budget = 500;
    trip.plan.days[0].items[2].start = '11:15';
    const meeting = trip.draft.fixedCommitments?.[0];
    if (meeting?.kind === 'event') meeting.startTime = '11:15';
    const booking = trip.plan.bookings[0];
    const cheaper = structuredClone(booking.options[1]);
    cheaper.name = 'G105 二等座';
    cheaper.price = 50;
    cheaper.sourceIds = ['cheaper'];
    const alternate = cheaper.transportService!;
    alternate.sourceId = 'cheaper';
    alternate.serviceId = 'G105';
    alternate.quote = alternate.quote.replace('G103', 'G105').replace('¥60', '¥50');
    cheaper.evidence = alternate.quote;
    trip.sources.push({ ...trip.sources.find(source => source.id === 'outbound-S1')!, id: 'cheaper', content: alternate.quote });
    booking.options.push(cheaper);
    const selection = { bookingId: booking.id, serviceKey: transportSelectionKey(booking.options[1].transportService!) };
    const original = structuredClone(trip);
    const result = buildTransportSelectionProposal(trip, selection, now);
    expect(result.plan.bookings[0].options.map(option => option.selected)).toEqual([false, true, false]);
    expect(result.plan.days[0].items[1]).toMatchObject({ title: '乘G103列车', start: '08:55', end: '09:55', optionIndex: 1, cost: 120 });
    expect(result.plan.days[0].items[2]).toEqual(original.plan.days[0].items[2]);
    expect(result.plan.budget[1]).toEqual(original.plan.budget[1]);
    expect(tripBudgetOverview(result).amount).toBe(150);
    expect(() => assertTransportSelectionReview(trip, result, selection)).not.toThrow();
    expect(trip).toEqual(original);
  });

  it('在未分摊往返票价的预算口径下改选并单独保留该班次费用', () => {
    const { trip, now } = fixture();
    const booking = trip.plan.bookings[0];
    trip.draft.includeTransport = false;
    trip.plan.budget = trip.plan.budget.filter(row => row.category === '餐饮');
    const selection = { bookingId: booking.id, serviceKey: transportSelectionKey(booking.options[1].transportService!) };
    const result = buildTransportSelectionProposal(trip, selection, now);
    expect(tripBudgetOverview(result).amount).toBe(30);
    expect(result.plan.budget).toEqual(trip.plan.budget);
    expect(result.plan.days[0].items[1].cost).toBe(120);
    expect(result.lastAdjustment?.changes[0]).toContain('¥200 → ¥120');
  });

  it('为了明确选定的出发时刻，仅挪动必要的自由活动', () => {
    const { trip, now } = fixture();
    const day = trip.plan.days[0];
    Object.assign(day.items[0], { title: '广场自由活动', end: '08:30' });
    const target = trip.plan.bookings[0].options[1].transportService!;
    const proposal = buildTransportSelectionProposal(trip, { bookingId: 'outbound', serviceKey: transportSelectionKey(target) }, now);
    expect(proposal.plan.days[0].items[0]).toMatchObject({ start: '07:55', end: '08:25' });
    expect(proposal.plan.days[0].items[2]).toEqual(day.items[2]);
  });

  it('把已有订单、旧证据、预算硬上限和已变化的候选分别拦在采用前', () => {
    const { trip, now } = fixture(), booking = trip.plan.bookings[0];
    const selection = { bookingId: booking.id, serviceKey: transportSelectionKey(booking.options[1].transportService!) };
    const staged = buildTransportSelectionProposal(trip, selection, now);
    expect(() => buildTransportSelectionProposal(trip, { ...selection, serviceKey: 'changed' }, now)).toThrow('候选已变化');
    const old = structuredClone(trip);
    old.sources.find(source => source.id === 'outbound-S1')!.queriedAt = new Date(now - 10800000).toISOString();
    expect(() => assertTransportSelectionReview(old, staged, selection)).toThrow('新近读取');
    const locked = { ...trip, bookedIds: [booking.id] };
    expect(() => buildTransportSelectionProposal(locked, selection, now)).toThrow('预订或实付');
    const capped = { ...trip, draft: { ...trip.draft, budget: 110 } };
    expect(() => buildTransportSelectionProposal(capped, selection, now)).toThrow('预算硬上限');
  });

  it('通过普通地图收尾同步落地班次、时间、引文及费用，保护会议和过夜记录', async () => {
    const { trip, now } = fixture(), original = structuredClone(trip);
    const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: false };
    const signal = new AbortController().signal;
    const browse = await prepareTripMap(trip, settings, signal);
    expect(browse.plan.bookings[0].options.map(option => option.selected)).toEqual([true, false]);
    const planned = await prepareTripMap(trip, settings, signal, undefined, undefined, undefined, { compareInitialChoices: true });
    expect(planned.plan.bookings[0].options.map(option => option.selected)).toEqual([false, true]);
    expect(planned.plan.days[0].items[1]).toMatchObject({ start: '08:55', end: '09:55', title: '乘G103列车', cost: 120, optionIndex: 1, sourceIds: ['outbound-S1'] });
    expect(planned.plan.days[0].items[2]).toEqual(original.plan.days[0].items[2]);
    expect(planned.plan.nightAssignments).toEqual(original.plan.nightAssignments);
    expect(planned.plan.stay).toEqual(original.plan.stay);
    expect(tripBudgetOverview(planned).amount).toBe(150);
    expect(planned.checks).toContainEqual(expect.objectContaining({ code: 'external_transport_schedule_choice', severity: 'info' }));
    expect(request).not.toHaveBeenCalled();
    expect(trip).toEqual(original);
    expect(solveFirstPlanSchedule(trip, now)).toEqual(solveFirstPlanSchedule(structuredClone(trip), now));
  });

  it('在两段费用都必须下降时比较组合，并保持被保护或资料不足的原方案', () => {
    const { trip, now, addLeg, saveCostAndRoutes } = fixture();
    addLeg('inbound', [['G202', 100, '16:00', '17:00'], ['G204', 60, '16:10', '17:10']], '杭州东站', '上海虹桥站');
    trip.plan.days[0].items.push(
      { ...activity('乘G202列车', '杭州东站→上海虹桥站', '15:45', '17:05', 'transport'), transport: '列车', bookingId: 'inbound', optionIndex: 0 },
      activity('返抵会合广场', '会合广场', '18:00', '18:15'),
    );
    trip.draft.budget = 280;
    saveCostAndRoutes();
    const result = solveFirstPlanSchedule(trip, now);
    expect(result.plan.bookings.map(booking => booking.options.findIndex(option => option.selected))).toEqual([1, 1]);
    expect(tripBudgetOverview(result).amount).toBe(270);

    const rejected = (change: (copy: SavedTrip) => void, gap?: string) => {
      const copy = structuredClone(trip);
      change(copy);
      const decision = solveFirstPlanSchedule(copy, now);
      expect(decision.plan).toEqual(copy.plan);
      expect(decision.checks.find(check => check.code === 'external_transport_schedule_choice')).toMatchObject({
        severity: 'warning', ...(gap ? { message: expect.stringContaining(gap) } : {}),
      });
    };
    rejected(copy => { copy.bookedIds = ['inbound']; }, '预订或实付');
    rejected(copy => { copy.sources.find(source => source.id === 'inbound-S1')!.queriedAt = new Date(now - 3 * 3600000).toISOString(); }, '新近读取');
    rejected(copy => { copy.directions = {}; }, '同方向');
    rejected(copy => { copy.plan.budget[1].amount = null; }, '费用缺少依据');
    rejected(copy => { copy.draft.budget = 265; }, '仍超过');
  });

  it('只有已测接驳时窗冲突时依然可替换，并保留原候车预留', () => {
    const { trip, now } = fixture();
    trip.draft.budgetHardLimit = false;
    trip.draft.budget = 500;
    const result = solveFirstPlanSchedule(trip, now);
    expect(result.plan.days[0].items[1]).toMatchObject({ start: '08:55', end: '09:55', title: '乘G103列车' });
    expect(result.checks.at(-1)).toMatchObject({ code: 'external_transport_schedule_choice', severity: 'info' });
  });

  it('核对产品、单人标价、两端日期以及整行证据且兼容常规价格校验', () => {
    const { trip, now } = fixture(), checked = revalidateTrip(structuredClone(trip));
    const selected = checked.plan.bookings[0].options[0], alternate = checked.plan.bookings[0].options[1];
    expect(verifyTransportService(checked, selected, now)).toMatchObject({ amount: 200 });
    expect(verifyTransportService(checked, alternate, now)).toMatchObject({ amount: 120 });
    for (const modify of [
      (row: string) => row.replace('上海虹桥站', '杭州东站').replace('→ 杭州东站', '→ 上海虹桥站'),
      (row: string) => row.replace('上海虹桥站', '上海虹桥站东出入口'),
      (row: string) => row.replace('→', '←'),
      (row: string) => row.replace(date, '2026-12-09'),
      (row: string) => `${row} 起价`,
      (row: string) => `${row} 一等座 ¥120`,
    ]) {
      const bad = structuredClone(checked), option = bad.plan.bookings[0].options[1];
      const source = bad.sources.find(source => source.id === option.transportService!.sourceId)!;
      source.content = option.transportService!.quote = modify(source.content!);
      expect(verifyTransportService(bad, option, now)).toHaveProperty('gap');
    }
  });

  it('同步替换午夜两侧引用与一次性费用，保留原交通中过夜归属', () => {
    const { trip, now, saveCostAndRoutes } = fixture();
    const arrivalDate = '2026-12-09';
    trip.draft.endDate = arrivalDate;
    trip.draft.fixedCommitments = [{ kind: 'event', id: 'conference', date: arrivalDate, title: '固定会议', city: '杭州', location: '会展中心', startTime: '05:25', endTime: '06:00' }];
    trip.plan.nightAssignments = [{ date, kind: 'transport', city: '在途', bookingId: 'outbound', note: '在列车内过夜' }];
    const [day] = trip.plan.days, [gather, train, conference] = day.items;
    day.items = [{ ...gather, start: '21:00', end: '21:30' },
      { ...train, title: '乘K101夜间列车', location: '上海虹桥站', start: '22:35', end: '23:59' }];
    trip.plan.days.push({ ...day, date: arrivalDate, items: [
      { ...train, title: '乘K101列车到达', location: '杭州东站', start: '00:00', end: '04:55' },
      { ...conference, start: '05:25', end: '06:00' },
    ] });
    for (const [index, option] of trip.plan.bookings[0].options.entries()) {
      const service = option.transportService!;
      service.serviceId = index ? 'K103' : 'K101';
      service.fareClass = '硬卧';
      service.departure.time = index ? '22:45' : '22:50';
      service.arrival.date = arrivalDate;
      service.arrival.time = index ? '04:20' : '04:50';
      option.name = `${service.serviceId} ${service.fareClass}`;
      delete option.costId;
      option.evidence = service.quote = `${date} ${option.name} 上海虹桥站 ${service.departure.time} → ${arrivalDate} 杭州东站 ${service.arrival.time} ¥${option.price}`;
      trip.sources.find(source => source.id === service.sourceId)!.content = service.quote;
    }
    trip.plan.budget[0].items = [];
    saveCostAndRoutes();
    const result = solveFirstPlanSchedule(trip, now);
    expect(result.plan.bookings[0].options.map(option => option.selected), JSON.stringify(result.checks.at(-1))).toEqual([false, true]);
    expect(result.plan.days[0].items.at(-1)).toMatchObject({ title: '乘K103夜间列车', start: '22:30', end: '23:59', cost: 120 });
    expect(result.plan.days[1].items[0]).toMatchObject({ title: '乘K103夜间列车到达', start: '00:00', end: '04:25', cost: null, costIncludedAt: date });
    expect(result.plan.nightAssignments).toEqual(trip.plan.nightAssignments);
    expect(result.plan.stay).toEqual(trip.plan.stay);
    const target = trip.plan.bookings[0].options[1].transportService!;
    const manual = buildTransportSelectionProposal(trip, { bookingId: 'outbound', serviceKey: transportSelectionKey(target) }, now);
    expect(manual.plan.days.map(day => day.items.find(item => item.bookingId === 'outbound')?.cost)).toEqual([120, null]);
    expect(manual.plan.nightAssignments).toEqual(trip.plan.nightAssignments);
  });

  it('住宿和铁路单独变更都超预算时联选两个有证据的候选', () => {
    const { trip, now, saveCostAndRoutes } = fixture();
    const nextDate = '2026-12-09';
    trip.draft.endDate = nextDate;
    trip.draft.budget = 245;
    const hotelTitle = '会展商务酒店', hotelId = 'hotel-stay', sourceId = 'hotel-source';
    const query = { propertyId: '12345', checkIn: date, checkOut: nextDate, adults: 2, rooms: 1 };
    const url = hotelQueryUrl(query), checkedAt = new Date(now).toISOString();
    const hotel = { ...trip.plan.bookings[0], category: 'hotel' as const, city: '杭州', title: hotelTitle, id: hotelId, sourceIds: [sourceId], url,
      options: [130, 90].map((price, index) => {
        const name = index ? '经济双床房' : '商务大床房';
        const evidence = `${name} 每间每晚 ¥${price}，已含税费和服务费`;
        return bookingOptionSchema.parse({ name, price, priceType: 'page', priceBasis: 'room_night', priceScope: 'trip_quote', selected: !index, sourceIds: [sourceId], evidence, url,
          hotelQuote: { sourceId, adults: 2, rooms: 1, checkIn: date, checkOut: nextDate, checkedAt, taxInclusive: true, taxQuote: evidence, cancellationQuote: '' } });
      }),
    };
    trip.sources.push({ id: sourceId, url, title: hotelTitle, state: 'read', kind: 'web', queriedAt: checkedAt, excerpt: '',
      hotelContext: { requested: query, observed: query, matched: true }, content: `${hotelTitle}\n酒店地址：杭州市湖滨路23号\n入住时间：14:00后\n${hotel.options.map(option => option.evidence).join('\n')}` });
    trip.plan.bookings.push(hotel);
    trip.plan.stay = { area: '会展中心', reason: '住一晚', nights: 1, nightlyBudget: 130,
      segments: [{ checkIn: date, checkOut: nextDate, city: '杭州', bookingId: hotelId, optionIndex: 0 }] };
    trip.plan.nightAssignments = [{ date, kind: 'hotel', city: '杭州', bookingId: hotelId, note: '' }];
    trip.plan.days[0].items.push({ ...activity('酒店入住', hotelTitle, '18:00', '19:00', 'hotel'), bookingId: hotelId, optionIndex: 0, cost: 130 });
    trip.plan.days.push({ date: nextDate, theme: '离店', city: '杭州', timeZone: 'Asia/Shanghai',
      items: [{ ...activity('酒店退房', hotelTitle, '10:00', '10:10', 'hotel'), bookingId: hotelId, optionIndex: 0 }] });
    trip.plan.budget.push({ category: '住宿', amount: 130, note: '一间房' });
    saveCostAndRoutes();
    const original = structuredClone(trip), result = solveFirstPlanSchedule(trip, now);
    expect(result.plan.stay.segments?.map(segment => segment.optionIndex)).toEqual([1]);
    expect(result.plan.bookings[0].options.map(option => option.selected)).toEqual([false, true]);
    expect(tripBudgetOverview(result).amount).toBe(240);
    expect(result.plan.nightAssignments).toEqual(original.plan.nightAssignments);
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'external_transport_schedule_choice', severity: 'info' }),
      expect.objectContaining({ code: 'external_hotel_schedule_choice', severity: 'info' }),
    ]));
    expect(trip).toEqual(original);
  });
});
