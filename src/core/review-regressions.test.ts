import { expect, it } from 'vitest';
import { demoTrip } from './demo';
import { researchGoalChecks, researchTasks, unfinishedResearch } from './planning-tasks';
import { checkNightCoverage } from './night-coverage';
import { checkPlan } from './validation';
import { actualStayWindows, hotelQuery, hotelQueryUrl, applyHotelPriceUpdate, verifiedHotelAssurance } from './hotel-quotes';
import { saveStayPrice, segmentLodgingLedger } from './lodging';
import { cancellationKind } from './price-evidence';
import { planningRunSchema } from './planning-run';
import { parseSavedTrip } from './storage';
import { hotelDecisionInputKey } from './hotel-facts';
import { dayRouteStops, routeDirectionQuery, placeLookupKey } from './route-map';
import { directionKey } from './directions';
import { adjustmentCommitIssues } from './adjustment-transaction';
import { checkRouteTimes } from './trip-validation';
import type { Source } from './types';

const settings = { model: 'test', hasKey: true, searchEnabled: true, hasAmapKey: false };
const source = (content: string): Source => ({ id: 'S1', title: '杭州西湖与灵隐寺游览资料', url: 'https://example.com/guide', content, excerpt: '', state: 'read', kind: 'web', queriedAt: new Date().toISOString() });

it('B1 西湖免费不能满足灵隐寺的票务事实要求', () => {
  const trip = demoTrip(); trip.draft.mustVisit = '灵隐寺';
  const tasks = researchTasks(trip.draft, 0, settings);
  expect(unfinishedResearch(tasks, [source('杭州西湖免费开放。灵隐寺的门票、开放时间与预约条件尚未取得。')], new Map([['S1', 'ticket']]), trip.draft)).toContain('must-visit:灵隐寺');
});

it('B2 今天读取的过去年份票价不能满足当前旅行的票务核查', () => {
  const trip = demoTrip(); trip.draft.mustVisit = '灵隐寺';
  const tasks = researchTasks(trip.draft, 0, settings);
  expect(unfinishedResearch(tasks, [source('本页仅存档2020年杭州灵隐寺门票30元，价格已失效，不适用于本次旅行。')], new Map([['S1', 'ticket']]), trip.draft)).toContain('must-visit:灵隐寺');
});

it('重复交通方向需要不同班次，返程要求原文方向、旅行日期和时刻一致', () => {
  const trip = demoTrip();
  Object.assign(trip.draft, { origin: '上海', waypoints: ['苏州', '上海'], destination: '苏州', startDate: '2027-04-01', endDate: '2027-04-04', startTime: '08:00', endTime: '19:00' });
  const tasks = researchTasks(trip.draft, 0, settings);
  const outbound = source('2027-04-01 G7020 上海站 08:20 → 苏州站 09:00');
  const wrongDirection = source('2027-04-04 G7021 上海站 09:20 → 苏州站 10:00');
  const lateReturn = source('2027-04-04 G7022 苏州站 18:55 → 上海站 19:35');
  const stale = { ...source('2027-04-04 G7023 苏州站 14:30 → 上海站 15:00'), queriedAt: '2020-03-01T00:00:00.000Z' };
  const undated = source('G7025 苏州站 14:30 → 上海站 15:00');
  const reversed = source('2027-04-04 G7025 苏州站 14:30 ← 上海站 15:00');
  const excerptOnly = { ...source(''), state: 'discovered' as const, excerpt: '2027-04-04 G7025 苏州站 14:30 → 上海站 15:00' };
  const early = source('2027-04-01 G7010 上海站 07:30 → 苏州站 07:59');
  expect(unfinishedResearch(tasks, [early], new Map(), trip.draft)).toContain('transport:上海:苏州');
  const preliminary = [outbound, { ...outbound, id: 'copied' }, lateReturn, stale, undated, reversed, excerptOnly];
  expect(unfinishedResearch(tasks, preliminary, new Map(), trip.draft)).toEqual(expect.arrayContaining(['transport:上海:苏州:2', 'transport:苏州:上海:2']));
  expect(unfinishedResearch(tasks, [wrongDirection], new Map(), trip.draft)).toContain('transport:苏州:上海:2');
  const additional = [source('2027-04-02 G7022 苏州站 08:20 → 上海站 09:00'), source('2027-04-03 G7024 上海站 08:20 → 苏州站 09:00'), source('2027-04-03 K372 苏州站 23:47 → 2027-04-04 上海站 00:45')];
  expect(unfinishedResearch(tasks, [outbound, ...additional], new Map(), trip.draft).filter(id => id.startsWith('transport:'))).toEqual([]);
});

it('已保存的必去地点缺口可以在补齐适用原文后自动解除', () => {
  const trip = demoTrip();
  Object.assign(trip.draft, { mustVisit: '灵隐寺', startDate: '2027-12-31', endDate: '2028-01-02' });
  const tasks = researchTasks(trip.draft, 0, settings);
  trip.checks = researchGoalChecks(tasks, [], new Map(), trip.draft);
  const id = 'must-visit:灵隐寺';
  expect(parseSavedTrip(JSON.parse(JSON.stringify(trip))).checks.some(check => check.code === 'research_goal_pending' && check.scope === id)).toBe(true);
  trip.sources = [source('2028年1月1日灵隐寺开馆08:00，需预约。')];
  const restored = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
  expect(restored.checks.some(check => check.code === 'research_goal_pending' && check.scope === id)).toBe(false);
  expect(restored.checks.some(check => check.code === 'research_goal_pending' && check.scope === 'transport:杭州:上海')).toBe(true);
});

it('B3 用户拒绝住宿自理，不能据关键词自动证明住宿自理', () => {
  const trip = demoTrip(); trip.draft.notes = '不要自行安排住宿，全部由助手安排酒店。'; trip.draft.description = '';
  trip.plan.stay.nights = 0; trip.plan.stay.segments = []; trip.plan.bookings = [];
  trip.plan.nightAssignments = trip.plan.days.slice(0, -1).map(day => ({ date: day.date, city: '杭州', kind: 'self_arranged' as const, note: '' }));
  expect(checkNightCoverage(trip.plan, trip.draft).some(check => check.severity === 'error')).toBe(true);
});

it('B4 只含服务费不能核实为含全部税费的指定日期报价', () => {
  const trip = demoTrip(), b = trip.plan.bookings.find(x => x.category === 'hotel')!;
  trip.draft.travelers = 1; trip.draft.roomCount = 1;
  b.id = 'audit-hotel'; b.title = '杭州测试酒店'; b.city = '杭州'; b.url = 'https://hotels.ctrip.com/hotels/123.html';
  b.options = [{ ...b.options[0], name: '大床房', price: 100, priceType: 'estimate', priceBasis: 'room_night', selected: true, extras: [], sourceIds: [], url: b.url }];
  trip.plan.bookings = [b]; trip.plan.stay.nights = 2;
  trip.plan.stay.segments = [{ checkIn: trip.plan.days[0].date, checkOut: trip.plan.days[2].date, city: '杭州', bookingId: b.id, optionIndex: 0 }];
  const q = hotelQuery(trip, 'audit-hotel:0', actualStayWindows(trip)[0]);
  const quote = '大床房 每晚 ¥100', taxQuote = '大床房 已含服务费', cancellationQuote = '大床房 18:00前免费取消';
  trip.sources = [{ id: 'audit-source', title: b.title, url: hotelQueryUrl(q), content: [quote, taxQuote, cancellationQuote].join('；'), excerpt: quote, queriedAt: new Date().toISOString(), kind: 'web', state: 'read', hotelContext: { requested: q, observed: { ...q }, matched: true } }];
  let accepted = false;
  try {
    applyHotelPriceUpdate(trip, { key: 'audit-hotel:0', sourceId: 'audit-source', quote, price: 100, kind: 'trip_quote', basis: 'room_night', taxQuote, cancellationQuote, estimateReason: '' });
    accepted = verifiedHotelAssurance(b, b.options[0], trip.sources, trip.draft, actualStayWindows(trip));
  } catch { /* Correct behavior may reject the unsupported tax guarantee. */ }
  expect(accepted).toBe(false);
});

it('B5 缺少日期或入住日锚点的18点不能证明取消窗口', () => {
  expect(cancellationKind('大床房 18:00前免费取消')).toBe('unknown');
});

it('B6 同房型两段100与300，第二段必须提示超过150每晚预期', () => {
  const trip = demoTrip(), b = trip.plan.bookings.find(x => x.category === 'hotel')!;
  trip.draft.travelers = 1; trip.draft.roomCount = 1; trip.draft.hotelNightlyBudget = 150;
  b.options[0].price = 100; b.options[0].extras = []; trip.plan.bookings = [b];
  trip.plan.stay.nights = 2;
  trip.plan.stay.segments = [0, 1].map(i => ({ checkIn: trip.plan.days[i].date, checkOut: trip.plan.days[i + 1].date, city: '杭州', bookingId: b.id, optionIndex: 0 }));
  saveStayPrice(b.options[0], trip.plan.stay.segments[0], trip.draft, { ...b.options[0], price: 100 });
  saveStayPrice(b.options[0], trip.plan.stay.segments[1], trip.draft, { ...b.options[0], price: 300 });
  expect(segmentLodgingLedger(trip.plan, trip.draft).amount).toBe(400);
  expect(checkPlan(trip.plan, trip.draft).some(check => /超出住宿预期/.test(check.message))).toBe(true);
});

it('B7 解除工具数上限后合法本地查询事件仍必须可恢复', () => {
  const now = new Date().toISOString();
  const state = { messages: [], events: Array.from({ length: 201 }, (_, i) => ({ id: String(i), tool: 'find_in_page', initiatedBy: 'agent', title: '本地事实查询', detail: 'S1', status: 'success', startedAt: now, finishedAt: now })), tasks: [], round: 14, calls: 201, status: 'limited', notes: '' };
  expect(planningRunSchema.shape.research.unwrap().shape.harness.unwrap().safeParse(state).success).toBe(true);
});

it('B8 酒店比较尚未完成，保存重开不能升级为complete', () => {
  const trip = demoTrip(); Object.assign(trip.draft, { origin: '杭州', destination: '杭州', mustVisit: '', waypoints: [], hotelNightlyBudget: null });
  trip.sources = []; trip.bookedIds = []; trip.placeLookups = {}; trip.directions = {};
  const hotel = trip.plan.bookings.find(x => x.category === 'hotel')!; Object.assign(hotel, { id: 'hotel', city: '杭州', title: '杭州测试酒店' });
  hotel.options = hotel.options.slice(0, 1); Object.assign(hotel.options[0], { selected: true, priceType: 'estimate', priceBasis: 'room_night', price: 100 });
  trip.plan.bookings = [hotel]; trip.plan.budget = [{ category: '住宿', amount: 200, note: '估算' }];
  trip.plan.stay = { area: '杭州', reason: '', nightlyBudget: 100, nights: 2, segments: [{ city: '杭州', checkIn: trip.draft.startDate, checkOut: trip.draft.endDate, bookingId: 'hotel', optionIndex: 0 }] };
  trip.plan.days.forEach((day, index) => { day.city = '杭州'; day.items = [{ start: '09:00', end: '10:00', title: index === 2 ? '退房' : '酒店休息', category: 'hotel', description: '', location: '杭州测试酒店', transport: '', cost: index === 2 ? 0 : 100, bookingId: 'hotel', sourceIds: [] }]; });
  trip.plan.nightAssignments = trip.plan.days.slice(0, -1).map(day => ({ date: day.date, city: '杭州', kind: 'hotel', bookingId: 'hotel', note: '' }));
  trip.checks = [...checkPlan(trip.plan, trip.draft), { severity: 'warning', message: '酒店综合比较尚未完成：缺少退改依据' }]; trip.status = 'needs_review';
  trip.plan.hotelDecision = { version: 1, inputKey: hotelDecisionInputKey(trip), decidedAt: new Date().toISOString(), status: 'insufficient', selectedKey: 'hotel:0', reason: '缺少退改依据', facts: [], comparisons: [], commutes: [], gaps: ['缺少退改依据'], requirements: [] };
  expect(parseSavedTrip(trip).status).not.toBe('complete');
});

it('B9 实际接驳需90分钟而只留30分钟，调整提交必须报告冲突', () => {
  const trip = demoTrip(); Object.assign(trip.draft, { origin: '杭州', destination: '杭州', mustVisit: '', waypoints: [], endDate: trip.draft.startDate });
  trip.plan.bookings = []; trip.plan.stay = { area: '', reason: '', nightlyBudget: null, nights: 0, segments: [] }; trip.plan.nightAssignments = [];
  trip.plan.days = [trip.plan.days[0]]; trip.plan.days[0].city = '杭州'; trip.bookedIds = []; trip.plan.budget = [{ category: '餐饮', amount: 100, note: '估算' }];
  trip.plan.days[0].items = ['甲景点', '乙景点'].map((name, index) => ({ start: index ? '10:30' : '09:00', end: index ? '12:00' : '10:00', title: name + '游览', category: 'sight', description: '', location: name, transport: '驾车', cost: 0, sourceIds: [] }));
  trip.placeLookups = Object.fromEntries(['甲景点', '乙景点'].map((name, index) => [placeLookupKey(name), { checkedAt: new Date().toISOString(), candidates: [{ id: name, name, city: '杭州市', address: name + '路1号', longitude: 120 + index * .1, latitude: 30, provider: 'amap', coordinateSystem: 'gcj02' }], selectedId: name, selection: 'manual' }]));
  const stops = dayRouteStops(trip, 0), query = routeDirectionQuery(trip, stops[0], stops[1])!;
  trip.directions = { [directionKey(query)]: { mode: 'driving', status: 'ready', queriedAt: new Date().toISOString(), duration: 1200, distance: 10000, message: '', parts: [{ kind: 'driving', name: '实际路线', path: [[120, 30], [120.1, 30]] }] } };
  trip.checks = checkPlan(trip.plan, trip.draft);
  const next = structuredClone(trip); Object.values(next.directions!)[0].duration = 5400;
  next.lastAdjustment = { title: '改交通方式', instruction: '修改交通', requestedAt: new Date().toISOString(), status: 'applied', beforeTotal: 100, afterTotal: 100, changes: ['交通方式变化'], issues: [] };
  expect(checkRouteTimes(next).some(check => check.code === 'route_time_conflict')).toBe(true);
  expect(adjustmentCommitIssues(trip, next).length).toBeGreaterThan(0);
});
