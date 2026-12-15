import { beforeEach, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { fetchPlaceUpdates, observedPlaces, pendingPlaceNames, placeLookupKey, selectPlace } from './route-map';
import { parseSavedTrip } from './storage';
import { runToolAgent } from './agent-harness';
import { placeContext } from './place-context';
import { planningFingerprint } from './planning-steps';
import { placeInvestigationSchema } from './place-investigation';
import { prepareTripMap } from './map-plan';
import type { Settings } from './types';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: true, searchEnabled: true };
const name = '云冈石窟景区外', key = placeLookupKey(name);
const url = (query: string) => `https://www.amap.com/search?query=${encodeURIComponent('大同 ' + query)}`;
const poi = (id: string, name: string, address = '云冈石窟', cityname = '大同市') => ({ id, name, address, cityname, type: '风景名胜;景点', location: '113.132,40.111' });
const initial = { pois: [poi('cave', '云冈石窟-第16窟', '云冈石窟景区内'), poi('park', '云冈石窟'), poi('visitor', '云冈石窟景区游客服务中心')] };
const call = (name: string, args: unknown) => ({ id: crypto.randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } });
const reply = (...calls: ReturnType<typeof call>[]) => ({ choices: [{ message: { content: null, tool_calls: calls } }] });
function fixture() {
  const trip = demoTrip(); trip.kind = 'ai'; trip.sources = []; trip.draft.destination = '大同'; trip.draft.diet = '清淡';
  trip.plan.days[0].city = '大同'; trip.plan.days[0].items = [{ ...trip.plan.days[0].items[0], category: 'meal', title: '景区外简餐与补水', location: name, cost: 60 }];
  return trip;
}
beforeEach(() => { request.mockReset(); });

it('模型自主补查并纠正被拒绝的洞窟选择，采用游客服务区域；保留证据和调查过程', async () => {
  const trip = fixture(); let round = 0;
  request.mockImplementation(async (op, payload) => {
    if (op === 'amap_poi') return initial;
    if (op === 'chat') {
      round++;
      if (round === 1) return reply(call('choose_location', { name, placeId: 'cave', kind: 'area', reason: '作为景区外简餐的停留点。', evidenceUrls: [url(name)] }));
      if (round === 2) { expect(JSON.stringify(payload.messages)).toContain('景区内部游览点'); return reply(call('search_places', { name, keywords: '云冈石窟 游客服务中心' })); }
      return reply(call('choose_location', { name, placeId: 'visitor', kind: 'area', reason: '采用游客服务中心作为游览后的区域接驳参考，排除洞窟；未确定具体餐厅及营业、价格。', evidenceUrls: [url('云冈石窟 游客服务中心')] }));
    }
    throw new Error('未预期的工具');
  });
  const result = await fetchPlaceUpdates(trip, [name], new AbortController().signal, false, undefined, settings);
  expect(result.lookups[key].selectedId).toBe('visitor'); expect(result.lookups[key].decision?.kind).toBe('area');
  expect(result.lookups[key].decision?.reason).toContain('未确定具体餐厅'); expect(result.events.map(event => event.status)).toEqual(['error', 'success', 'success']);
  expect(request.mock.calls.filter(([op]) => op === 'chat')).toHaveLength(3);
  const restored = parseSavedTrip({ ...trip, sources: result.sources.map((source, index) => ({ ...source, id: `S${index + 1}` })), placeLookups: result.lookups, research: result.events });
  expect(restored.placeLookups?.[key]).toEqual(result.lookups[key]); expect(restored.research).toHaveLength(3);
  const imported = structuredClone(restored); imported.placeLookups![key].decision!.evidenceUrls.push('file:///private', 'https://user:password@example.com/private');
  expect(parseSavedTrip(imported).placeLookups![key].decision!.evidenceUrls).toEqual(result.lookups[key].decision!.evidenceUrls);
});

it('旧版未选候选不再等待七天，交给 Agent；主动指定的地点持续优先，不会被刷新抹去', async () => {
  const trip = fixture(); trip.placeLookups = { [key]: { checkedAt: new Date().toISOString(), candidates: [] } };
  expect(pendingPlaceNames(trip, [name])).toEqual([name]);
  request.mockResolvedValue(initial);
  const first = await fetchPlaceUpdates(trip, [name], new AbortController().signal);
  const chosen = selectPlace({ ...trip, placeLookups: first.lookups }, name, 'visitor');
  request.mockClear();
  const result = await fetchPlaceUpdates(chosen, [name], new AbortController().signal, true, undefined, settings);
  expect(request).not.toHaveBeenCalled(); expect(result.lookups[key].selectedId).toBe('visitor'); expect(result.lookups[key].selection).toBe('manual');
});

it('主方案地图恢复采用已完成的地点调查，跳过重复的初查和模型调用', async () => {
  const trip = fixture();
  trip.draft.origin = trip.draft.destination = '大同';
  trip.plan.days = trip.plan.days.slice(0, 1);
  trip.plan.bookings = [];
  const candidates = observedPlaces(initial), checkedAt = trip.updatedAt;
  trip.placeLookups = { [key]: { candidates, checkedAt, queryCity: '大同', queryStatus: 'success' } };
  const evidenceUrl = url('云冈石窟 游客服务中心');
  const chosen = { ...trip.placeLookups[key], selectedId: 'visitor', selection: 'automatic',
    decision: { kind: 'area', reason: '采用景区外游客服务中心作为可到达的接驳参考点。', evidenceUrls: [evidenceUrl] } };
  const snapshot = placeInvestigationSchema.parse({ inputKey: planningFingerprint({ scope: 'geography', contexts: [placeContext(trip, name)] }), names: [name],
    state: { messages: [], events: [], tasks: [], round: 2, calls: 2, status: 'completed', notes: '' },
    sources: [{ id: 'observed-visitor', title: '游客服务中心', url: evidenceUrl, excerpt: '高德实测位置候选', queriedAt: checkedAt, kind: 'map', state: 'read', places: candidates }],
    lookups: { [key]: chosen }, urls: [evidenceUrl], searches: [[name, ['初查', '补查游客服务中心']]], completed: [name], outcome: [],
  });
  const checkpoint = vi.fn(async () => {});
  const resumed = await prepareTripMap(trip, settings, new AbortController().signal, undefined, undefined, undefined, { places: { resume: snapshot, checkpoint } });
  expect(resumed.placeLookups?.[key]).toMatchObject({ selectedId: 'visitor', checkedAt, decision: { kind: 'area', evidenceUrls: [evidenceUrl] } });
  expect(resumed.sources.filter(source => source.id === 'observed-visitor')).toHaveLength(1);
  expect(request.mock.calls.filter(([op, payload]) => op === 'chat' || op === 'amap_poi' && payload.keywords === name)).toEqual([]);
  expect(checkpoint).not.toHaveBeenCalled();
});

it('唯一明确地点直接定位，无额外模型费用；丢弃外地同名结果并保存行政和类型信息', async () => {
  const trip = fixture();
  request.mockResolvedValue({ pois: [poi('foreign', '测试酒店', '外地', '北京市'), { ...poi('local', '测试酒店'), type: '住宿服务;酒店', adname: '云冈区', adcode: '140214' }] });
  const result = await fetchPlaceUpdates(trip, ['测试酒店'], new AbortController().signal, false, undefined, settings);
  expect(request).toHaveBeenCalledTimes(1); expect(result.lookups['测试酒店'].selectedId).toBe('local');
  expect(result.lookups['测试酒店'].candidates[0]).toMatchObject({ city: '大同市', district: '云冈区', type: '住宿服务;酒店', adcode: '140214' });
});

it('Agent 可查真实坐标附近并读网页后提交；搜索摘要和未发现链接不能充当已读证据', async () => {
  const trip = fixture(); let round = 0;
  request.mockImplementation(async (op) => {
    if (op === 'amap_poi') return initial;
    if (op === 'amap_nearby') return { pois: [{ ...poi('food', '游客服务区餐厅', '云冈石窟游客服务区'), type: '餐饮服务' }] };
    if (op === 'search') return { results: [{ title: '服务说明', url: 'https://official.example.com/services', snippet: '摘要不等于正文' }] };
    if (op === 'read_page') return { title: '服务说明', content: '游客服务区提供餐饮服务。人均消费、营业日期尚需以页面明确内容为准。', links: [] };
    if (++round === 1) return reply(call('read_page', { url: 'https://invented.example.com/' }), call('search_nearby', { name, anchorId: 'visitor', keywords: '餐饮' }));
    if (round === 2) return reply(call('search_web', { name, query: '云冈石窟 餐饮 官方' }));
    if (round === 3) return reply(call('read_page', { url: 'https://official.example.com/services' }));
    return reply(call('choose_location', { name, placeId: 'food', kind: 'area', reason: '作为已查到的餐饮服务区域参考，不承诺具体菜品、营业或价格。', evidenceUrls: [url('餐饮') + '&center=113.132,40.111', 'https://official.example.com/services'] }));
  });
  const result = await fetchPlaceUpdates(trip, [name], new AbortController().signal, false, undefined, settings);
  expect(result.lookups[key].selectedId).toBe('food'); expect(result.events[0].status).toBe('error');
  expect(request.mock.calls.filter(([op]) => op === 'read_page')).toHaveLength(1);
  expect(result.sources.some(source => source.kind === 'web' && source.content)).toBe(true);
});

it('未观察到的地点和伪造依据被拒绝；到上限仍未查明时保留行程而不要求用户判断', async () => {
  const trip = fixture(); const original = JSON.stringify(trip.plan);
  request.mockImplementation(async op => op === 'amap_poi' ? initial : reply(call('choose_location', { name, placeId: 'invented', kind: 'specific', reason: '这个地点很好适合当前行程。', evidenceUrls: ['https://invented.example.com/'] })));
  const result = await fetchPlaceUpdates(trip, [name], new AbortController().signal, false, undefined, settings);
  expect(result.lookups[key].selectedId).toBeUndefined(); expect(result.lookups[key].decision?.reason).toContain('次数上限');
  expect(result.events.every(event => event.status === 'error')).toBe(true); expect(request.mock.calls.filter(([op]) => op === 'chat')).toHaveLength(7);
  expect(JSON.stringify(trip.plan)).toBe(original);
});

it('模型中断会保存已落实的决策和之前资料，不将其回退为未选择', async () => {
  const trip = fixture(); let round = 0;
  request.mockImplementation(async op => {
    if (op === 'amap_poi') return initial;
    if (++round === 1) return reply(call('search_places', { name, keywords: '云冈石窟 游客服务中心' }));
    if (round === 2) return reply(call('choose_location', { name, placeId: 'visitor', kind: 'area', reason: '选择游客服务区域作为接驳参考，具体餐厅尚未确定。', evidenceUrls: [url('云冈石窟 游客服务中心')] }));
    throw new Error('模型连接中断');
  });
  const result = await fetchPlaceUpdates(trip, [name, '另一景区外'], new AbortController().signal, false, undefined, settings);
  expect(result.lookups[key].selectedId).toBe('visitor'); expect(result.errors).toEqual(['模型连接中断']);
  expect(result.lookups[placeLookupKey('另一景区外')].decision?.kind).toBe('unresolved'); expect(result.sources.length).toBeGreaterThan(2);
});

it('文字回答不会代替工具提交；取消后不再发模型请求', async () => {
  let done = false; const execute = vi.fn(async () => { done = true; return { accepted: true }; });
  request.mockResolvedValueOnce({ choices: [{ message: { content: '请用户自己选一个地点' } }] }).mockResolvedValueOnce(reply(call('choose', { name: '测试地点' })));
  await runToolAgent({ settings, signal: new AbortController().signal, tools: [{}], messages: [], execute, remaining: () => done ? [] : ['测试地点'] });
  expect(request).toHaveBeenCalledTimes(2); expect(execute).toHaveBeenCalledTimes(1);
  const controller = new AbortController(); controller.abort(); request.mockClear();
  await expect(runToolAgent({ settings, signal: controller.signal, tools: [], messages: [], execute, remaining: () => ['测试地点'] })).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
});

it('单轮返回过多工具调用也不能突破调用额度，给剩余目标保留明确状态', async () => {
  const execute = vi.fn(async () => ({ result: '已查询' }));
  request.mockResolvedValue(reply(...Array.from({ length: 6 }, () => call('search_places', { name: '测试地点', keywords: '测试入口' }))));
  const result = await runToolAgent({ settings, signal: new AbortController().signal, tools: [{}], messages: [], execute, remaining: () => ['测试地点'], maxCalls: 2 });
  expect(execute).toHaveBeenCalledTimes(2); expect(request).toHaveBeenCalledTimes(1); expect(result.remaining).toEqual(['测试地点']); expect(result.events.filter(event => event.status === 'error')).toHaveLength(4);
});
