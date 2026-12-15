import { beforeEach, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { draftSchema, type Settings } from './types';
import { locationCity, moveWaypoint, routeInstruction, routeLabel, routeLegs, routeStops, transportResearchLegs, unconfirmedRoute } from './trip-route';
import { parseSavedTrip } from './storage';
import { tripMarkdown } from './export';
import { BudgetController } from './budget';
import { checkPlan, draftErrors } from './validation';
import { extractRequirements, generateTrip } from './agent';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { model: 'deepseek-flash', searchEnabled: false, hasKey: true, hasAmapKey: false };
const completion = (value: unknown) => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] });
beforeEach(() => request.mockReset());

it('途经地不设固定数量上限，顺序完整保存、导出并传入规划要求', () => {
  const trip = demoTrip(); trip.draft.waypoints = Array.from({ length: 256 }, (_, index) => `途经地点${index + 1}`);
  expect(draftSchema.parse(trip.draft).waypoints).toHaveLength(256);
  expect(parseSavedTrip(JSON.parse(JSON.stringify(trip))).draft.waypoints).toEqual(trip.draft.waypoints);
  const label = routeLabel(trip.draft); expect(tripMarkdown(trip)).toContain(label);
  expect(routeInstruction(trip.draft)).toContain(JSON.stringify(routeStops(trip.draft)));
  expect(routeLegs(trip.draft)).toHaveLength(257);
});
it('旧草稿和旧行程没有途经地字段时仍可恢复，新增字段不会丢弃原数据', () => {
  const trip = demoTrip(), { waypoints: _waypoints, ...legacy } = trip.draft;
  expect(draftSchema.parse(legacy).waypoints).toEqual([]);
  expect(parseSavedTrip({ ...trip, draft: legacy }).draft.destination).toBe(trip.draft.destination);
});
it('上下移动保留重复站点及其顺序，空白途经地提示填写而不是静默丢弃', () => {
  const { draft } = demoTrip();
  expect(moveWaypoint(['苏州', '南京', '苏州'], 1, -1)).toEqual(['南京', '苏州', '苏州']);
  expect(moveWaypoint(['苏州', '南京'], 0, -1)).toEqual(['苏州', '南京']);
  expect(routeStops({ origin: '上海', destination: '上海', waypoints: ['苏州', '苏州'] })).toEqual(['上海', '苏州', '苏州', '上海']);
  expect(draftErrors({ ...draft, waypoints: ['苏州', '  '] }).join()).toContain('空白途经地');
});
it('自由描述可以提取途经地；只修改其他需求时保留列表，明确清除时才清空', async () => {
  const { draft } = demoTrip(); draft.waypoints = ['苏州', '南京'];
  request.mockResolvedValueOnce(completion({ budget: 2500 }));
  expect((await extractRequirements('改成2500元', draft, settings, new AbortController().signal)).waypoints).toEqual(['苏州', '南京']);
  request.mockResolvedValueOnce(completion({ waypoints: ['无锡', '常州'] }));
  expect((await extractRequirements('先经过无锡再去常州', draft, settings, new AbortController().signal)).waypoints).toEqual(['无锡', '常州']);
  request.mockResolvedValueOnce(completion({ waypoints: [] }));
  expect((await extractRequirements('取消所有途经地', draft, settings, new AbortController().signal)).waypoints).toEqual([]);
});
it('返回出发地的环线也预留跨站交通预算，不因首尾相同漏算', () => {
  const { draft } = demoTrip(); draft.destination = draft.origin; draft.waypoints = ['苏州'];
  const budget = new BudgetController(draft);
  expect(budget.strategy.allocations.find(item => item.category === 'intercity')!.target).toBeGreaterThan(0);
  expect(budget.strategy.assumptions.join()).toContain('上海 → 苏州 → 上海');
});
it('地图优先按途经当天和酒店的实际城市查询，无法确定时不强行限定到最后一站', () => {
  const trip = demoTrip(); trip.draft.waypoints = ['苏州']; trip.plan.days[0].city = '苏州'; trip.plan.days[0].items[0].location = '拙政园';
  expect(locationCity(trip, '拙政园')).toBe('苏州'); expect(locationCity(trip, '尚未明确地点')).toBe('全国');
});
it('确认途经顺序，遗漏或倒序时保留方案并提示核对', () => {
  const trip = demoTrip(); trip.draft.waypoints = ['苏州', '南京'];
  trip.plan.days[0].items = [{ ...trip.plan.days[0].items[0], title: '上海到苏州', location: '上海 → 苏州' }];
  trip.plan.days[1].items = [{ ...trip.plan.days[1].items[0], title: '苏州到南京', location: '苏州 → 南京' }];
  trip.plan.days[2].items = [{ ...trip.plan.days[2].items[0], title: '南京到杭州', location: '南京 → 杭州' }];
  expect(unconfirmedRoute(trip.plan, trip.draft)).toEqual([]);
  [trip.draft.waypoints[0], trip.draft.waypoints[1]] = ['南京', '苏州'];
  expect(checkPlan(trip.plan, trip.draft).some(check => check.message.includes('途经顺序'))).toBe(true);
});
it('真实规划调度接口收到完整路线，初步交通查询按各相邻站点展开（离线模拟）', async () => {
  const { draft, plan } = demoTrip(); draft.waypoints = ['苏州', '南京']; plan.bookings = [];
  draft.includeTransport = false;
  let chats = 0;
  request.mockImplementation(async (operation: string) => operation === 'search' ? { results: [] } : operation === 'chat' ? completion(chats++ === 0 ? '调查资料已整理' : plan) : {});
  const result = await generateTrip(draft, { ...settings, searchEnabled: true }, new AbortController().signal, () => {});
  const queries = request.mock.calls.filter(call => call[0] === 'search').map(call => call[1].query as string);
  expect(queries.some(query => query.includes('上海 到 苏州'))).toBe(true); expect(queries.some(query => query.includes('苏州 到 南京'))).toBe(true); expect(queries.some(query => query.includes('南京 到 杭州'))).toBe(true);
  expect(queries.find(query => query.includes('上海 到 苏州'))).toContain(`${draft.startDate} ${draft.startTime}后出发`);
  expect(queries.find(query => query.includes('苏州 到 南京'))).toContain('途经日期待定');
  expect(queries.find(query => query.includes('杭州 到 上海'))).toContain(`${draft.endDate} 回程`);
  expect(queries.filter(query => query.includes('班次时刻')).every(query => !query.includes('全程预算每人'))).toBe(true);
  const prompt = JSON.stringify(request.mock.calls.find(call => call[0] === 'chat')![1]);
  expect(prompt).toContain('waypoints'); expect(result.draft.waypoints).toEqual(['苏州', '南京']);
  const restored = parseSavedTrip(JSON.parse(JSON.stringify(result)));
  expect(restored.checks.filter(check => check.code === 'research_goal_pending').map(check => check.scope)).toContain('transport:杭州:上海');
});

it('环线各方向分别保留，相邻同城不生成班次目标', () => {
  expect(transportResearchLegs({ origin: '上海市', waypoints: ['上海', '苏州', '上海'], destination: '苏州' })).toEqual([
    { id: 'transport:上海:苏州', from: '上海', to: '苏州', boundary: 'departure' },
    { id: 'transport:苏州:上海', from: '苏州', to: '上海', boundary: undefined },
    { id: 'transport:上海:苏州:2', from: '上海', to: '苏州', boundary: undefined },
    { id: 'transport:苏州:上海:2', from: '苏州', to: '上海市', boundary: 'return' },
  ]);
  expect(transportResearchLegs({ origin: '上海市', destination: '上海' })).toEqual([]);
});
