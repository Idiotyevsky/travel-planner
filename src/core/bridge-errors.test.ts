import { afterEach, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn() }));
import { loadPlanningRun, loadPlanningRuns, loadPlanningRunSummaries, request } from '../platform/bridge';
import { demoTrip } from './demo';
import { newPlanningRun } from './planning-run';
import { planningRunSummary } from './planning-run-summary';
import { toolFailure } from './tool-result';
afterEach(() => { vi.unstubAllGlobals(); });
it('结构化服务错误保留可读原因及重试分类，不被界面误报为JSON格式错误', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { error: '请求过于频繁', status: 429, retryAfter: 30 } }), { status: 400 })));
  try { await request('chat', {}); throw new Error('应失败'); }
  catch (error) { expect(error).toBeInstanceOf(Error); expect(error).toMatchObject({ message: '请求过于频繁', status: 429 }); expect(toolFailure(error)).toMatchObject({ code: 'rate_limit', retryable: true, retryAfter: 30 }); }
});

it('重新打开时只恢复确有生成缺口的旧任务，局部资料更新照常完成', async () => {
  const trip = demoTrip();
  const legacy = { ...newPlanningRun(trip.draft, 'legacy'), status: 'completed', result: trip, warnings: ['方案总览待完善：返回格式异常'] };
  const ready = { ...newPlanningRun(trip.draft, 'ready'), status: 'completed', overviewStatus: 'ready', result: trip };
  const partial = { ...ready, id: 'partial', overviewStatus: 'failed' };
  const priorDay = { ...ready, id: 'prior-day', warnings: [`${trip.plan.days[1].date}安排待完善：沿用原方案`] };
  const evidence = { ...priorDay, id: 'evidence', mode: 'booking_evidence' };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([legacy, ready, partial, priorDay, evidence]))));

  const runs = await loadPlanningRuns();
  expect(runs.map(run => [run.id, run.status])).toEqual([
    ['legacy', 'interrupted'], ['partial', 'interrupted'], ['prior-day', 'interrupted'],
  ]);
});

it('读取任务列表只返回摘要，打开指定任务时才取原文和草案', async () => {
  const previous = demoTrip();
  const run = { ...newPlanningRun(previous.draft, 'summary-target', previous), revision: 2 };
  const summary = planningRunSummary(run)!;
  const fetchBridge = vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/__bridge/load_planning_run_summaries') return Response.json([summary]);
    expect(url).toBe('/__bridge/load_planning_run');
    expect(JSON.parse(String(init.body))).toEqual({ id: run.id });
    return Response.json(run);
  });
  vi.stubGlobal('fetch', fetchBridge);

  expect(await loadPlanningRunSummaries()).toEqual([JSON.parse(JSON.stringify(summary))]);
  expect(fetchBridge.mock.calls.map(([url]) => url)).toEqual(['/__bridge/load_planning_run_summaries']);
  expect(await loadPlanningRun(run.id)).toMatchObject({ id: run.id, revision: 2, previous: { id: previous.id } });
  expect(fetchBridge.mock.calls.map(([url]) => url)).toEqual(['/__bridge/load_planning_run_summaries', '/__bridge/load_planning_run']);
});
