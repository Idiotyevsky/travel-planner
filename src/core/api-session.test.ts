import { beforeEach, expect, it, vi } from 'vitest';
import { ApiSession } from './api-session';
import { apiRunSchema, mergeApiRuns, parseReportedUsage, usageTotals } from './api-usage';
import { demoTrip } from './demo';
import { generateTrip } from './agent';
import { runToolAgent, type AgentState } from './agent-harness';
import { factValidity } from './evidence-freshness';
import { newPlanningRun, planningRunSchema } from './planning-run';
import { planningProviderReplay } from './planning-provider-responses';
import { providerRecoverySchema } from './provider-recovery';
import { ResearchSession } from './research';
import { parseSavedTrip } from './storage';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const response = (content: unknown = {}) => ({ model: 'deepseek-flash', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }], usage: { prompt_tokens: 1000, prompt_cache_hit_tokens: 600, prompt_cache_miss_tokens: 400, completion_tokens: 100 } });
const signal = () => new AbortController().signal;
beforeEach(() => { request.mockReset(); });

it('余额不足只发送一次，停止后续模型与搜索，允许读取已有网页并在处理账号后重新继续', async () => {
  const session = new ApiSession('planning', '余额不足');
  request.mockRejectedValueOnce(new Error(JSON.stringify({status:402,error:'账户余额不足'})));
  await expect(session.request('chat', {step:1}, signal())).rejects.toThrow('余额');
  expect(session.availableModels()).toBe(0);
  await expect(session.request('chat', {step:2}, signal(), {essential:true})).rejects.toThrow('停止后续');
  await expect(session.request('search', {query:'新查询'}, signal())).rejects.toThrow('停止后续');
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValue({content:'已授权的公开网页'});
  await session.request('read_page', {url:'https://example.com/'}, signal());
  session.finish(); expect(session.run.status).toBe('failed');
  expect(session.run.calls[0].failure).toMatchObject({code:'account',retryable:false,outcome:'not_completed'});
  expect(session.run.calls).toHaveLength(2);
  const continued = new ApiSession('planning','用户继续','balanced',undefined,undefined,session.snapshot());
  request.mockResolvedValue(response());
  await continued.request('chat', {step:3}, signal());
  expect(request).toHaveBeenCalledTimes(3);
});

it('恢复回执未知的模型调用时不在同阶段自动重发，其他只读查询可继续', async () => {
  const original = new ApiSession('planning', '中断前');
  request.mockResolvedValue(response());
  await original.request('chat', {}, signal());
  const saved = original.snapshot(); saved.calls[0].status = 'running';
  const restored = new ApiSession('planning', '恢复', 'balanced', undefined, undefined, saved);
  request.mockClear();
  await expect(restored.request('chat', {changed:true}, signal())).rejects.toThrow('回执未知');
  expect(request).not.toHaveBeenCalled();
  await restored.request('amap_poi', {city:'杭州'}, signal());
  expect(request).toHaveBeenCalledTimes(1);
});

it('发出前等待派发意图写入，恢复时同一外部查询不会自动重发', async () => {
  const payload = { query: '回归查询' };
  const snapshots: ReturnType<ApiSession['snapshot']>[] = [];
  const original = new ApiSession('planning', '中断前', 'balanced', undefined, async run => {
    snapshots.push(run);
    if (run.calls[0].status === 'running' && run.calls[0].dispatched) throw new Error('检查点写入失败');
  });
  await expect(original.request('search', payload, signal())).rejects.toThrow('检查点');
  expect(request).not.toHaveBeenCalled();
  const intent = snapshots.find(run => run.calls[0].dispatched)!;
  expect(intent.calls[0].requestDigest).toBeTruthy();
  const restored = new ApiSession('planning', '恢复', 'balanced', undefined, undefined, intent);
  await expect(restored.request('search', payload, signal(), { stage: 'other' })).rejects.toThrow('回执未知');
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValue({ results: [] });
  await restored.request('search', { query: '不同查询' }, signal());
  expect(request).toHaveBeenCalledTimes(1);
});

it('恢复任务沿用保存的明确上限，不因当前模式扩大授权', async () => {
  const saved = new ApiSession('planning', '有限验收', 'balanced').snapshot();
  saved.limits = { modelCalls: 2, serviceCalls: 1 };
  const session = new ApiSession('planning', '恢复', 'thorough', undefined, undefined, saved);
  request.mockResolvedValue(response()); session.reserveForResult(1);
  expect(session.researchModels()).toBe(1);
  await session.request('chat', {}, signal()); expect(session.researchModels()).toBe(0);
  await expect(session.request('chat', {}, signal())).rejects.toThrow('整理方案');
  await session.request('chat', {}, signal(), { essential: true });
  await expect(session.request('chat', {}, signal(), { essential: true })).rejects.toThrow('2');
  expect(request).toHaveBeenCalledTimes(2);
});

it('恢复宿主限流回执后遵守原截止时间，并在两次同请求限流后停止', async () => {
  const clock = new Date('2026-12-03T09:30:00Z');
  const retryAtMs = +clock + 15_000;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(clock);
  try {
    const snapshots: ReturnType<ApiSession['snapshot']>[] = [];
    const original = new ApiSession('planning', '原任务', 'balanced', undefined, run => { snapshots.push(run); });
    const payload = { step: 1 };
    request.mockResolvedValueOnce(response());
    await original.request('chat', payload, signal());
    const run = newPlanningRun(demoTrip().draft, '限流后恢复');
    run.apiRun = snapshots.find(snapshot => snapshot.calls[0].dispatched)!;
    run.apiRun.limits = { modelCalls: 3, serviceCalls: 1 };
    const call = run.apiRun.calls[0];
    const hostReceipts = providerRecoverySchema.array().parse([{
      kind: 'rate_limited', id: call.id, operation: call.operation, stage: call.stage, digest: call.requestDigest,
      observedAtMs: +clock, rejection: { status: 429, error: '请在原等待期后重试。', retryAtMs },
    }]);
    planningProviderReplay({ run, hostReceipts, save: async () => {} });
    const restored = new ApiSession('planning', '恢复', 'thorough', undefined, undefined, run.apiRun);
    await expect(restored.request('chat', payload, signal())).rejects.toMatchObject({ status: 429, retryAtMs });
    expect(restored.run.calls[0]).toMatchObject({ status: 'error', dispatched: true, inputTokens: null, failure: { code: 'rate_limit', outcome: 'not_completed', retryAtMs } });
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce({ content: '可继续读取的公开资料' });
    await restored.request('read_page', { url: 'https://example.com/' }, signal());
    vi.setSystemTime(retryAtMs);
    request.mockRejectedValueOnce(Object.assign(new Error('仍然限流'), { status: 429, retryAfter: 0 }));
    await expect(restored.request('chat', payload, signal())).rejects.toThrow('仍然限流');
    const restarted = new ApiSession('planning', '再次恢复', 'thorough', undefined, undefined, restored.snapshot());
    expect(restarted.availableModels()).toBe(1);
    await expect(restarted.request('chat', payload, signal())).rejects.toThrow('两次明确限流');
    expect(request).toHaveBeenCalledTimes(3);
    request.mockResolvedValueOnce(response());
    await restarted.request('chat', { step: 2 }, signal());
    expect(restarted.availableModels()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('恢复仅预留的调用时退回额度，旧版派发状态未知的调用仍保留额度', async () => {
  const snapshots: ReturnType<ApiSession['snapshot']>[] = [];
  const original = new ApiSession('planning', '恢复额度', 'economy', undefined, usage => { snapshots.push(usage); });
  request.mockResolvedValue(response());
  await original.request('chat', { step: 1 }, signal());
  await original.request('search', { query: '额外查询' }, signal());
  const saved = original.snapshot();
  saved.limits = { modelCalls: 1, serviceCalls: 1 };
  saved.calls = [snapshots[0].calls[0], snapshots[3].calls[1]];
  expect(saved.calls.every(call => call.status === 'running' && call.dispatched === false)).toBe(true);

  const restored = new ApiSession('planning', '继续', 'thorough', undefined, undefined, saved);
  expect(restored.availableModels()).toBe(1);
  expect(restored.availableServices()).toBe(1);
  expect(restored.run.calls.every(call => call.failure?.outcome === 'not_completed')).toBe(true);
  request.mockClear();
  await restored.request('chat', { step: 1 }, signal());
  await restored.request('search', { query: '额外查询' }, signal());
  expect(request).toHaveBeenCalledTimes(2);
  expect(usageTotals([restored.snapshot()])).toMatchObject({ modelCalls: 1, services: 1 });

  delete saved.calls[0].requestDigest;
  const legacy = new ApiSession('planning', '继续旧任务', 'balanced', undefined, undefined, saved);
  expect(legacy.availableModels()).toBe(0);
  await expect(legacy.request('chat', { step: 2 }, signal())).rejects.toThrow('回执未知');
  expect(request).toHaveBeenCalledTimes(2);
});

it('宿主明确拒绝派发时归还额度，恢复新调用可正常使用', async () => {
  const usage = new ApiSession('planning', '单次结果预算').snapshot();
  usage.limits = { modelCalls: 1, serviceCalls: 1 };
  const session = new ApiSession('planning', '单次结果预算', 'balanced', undefined, undefined, usage);
  session.reserveForResult(1);
  request.mockRejectedValueOnce(Object.assign(new Error('任务暂未取得派发许可'), { code: 'interrupted', dispatchState: 'not_admitted' })).mockResolvedValueOnce(response());
  await expect(session.request('chat', {}, signal(), { essential: true })).rejects.toThrow('派发许可');
  expect(session.availableModels()).toBe(1);
  expect(session.researchModels()).toBe(0);
  expect(session.snapshot().calls[0]).toMatchObject({ dispatched: false, failure: { outcome: 'not_completed' } });
  await session.request('chat', {}, signal(), { essential: true });
  expect(usageTotals([session.snapshot()]).modelCalls).toBe(1);
});

it('落盘成功的原始回复跨重启复用，用量只计一次，主动发起的后续请求仍可执行', async () => {
  const runtime = { run: newPlanningRun(demoTrip().draft, 'provider-receipt'), save: async () => {} };
  let saved = runtime.run;
  const original = new ApiSession('planning', '模型回执', 'balanced', undefined, usage => {
    runtime.run.apiRun = usage;
    saved = planningRunSchema.parse(JSON.parse(JSON.stringify(runtime.run))) as typeof saved;
  }, undefined, request, planningProviderReplay(runtime));
  const first = response({ title: '服务原始回复' });
  const payload = { model: 'deepseek-flash', messages: [{ content: '安排行程' }] };
  const options = { stage: 'overview' };
  request.mockResolvedValueOnce(first).mockResolvedValue(response({ title: '另一次回复' }));
  await expect(original.request('chat', payload, signal(), options)).resolves.toEqual(first);
  const receipt = { run: saved, save: runtime.save };
  const restored = new ApiSession('planning', '接续模型回执', 'balanced', undefined, undefined, saved.apiRun, request, planningProviderReplay(receipt));
  await expect(restored.request('chat', payload, signal(), options)).resolves.toEqual(first);
  expect(request).toHaveBeenCalledTimes(1);
  expect(usageTotals([restored.snapshot()])).toMatchObject({ modelCalls: 1, cached: 1, inputTokens: 1000 });
  await expect(original.request('chat', payload, signal(), options)).resolves.not.toEqual(first);
  expect(request).toHaveBeenCalledTimes(2);

  delete saved.providerResponses;
  const former = new ApiSession('planning', '旧版成功记录', 'balanced', undefined, undefined, saved.apiRun, request, planningProviderReplay({ ...receipt, run: saved }));
  await expect(former.request('chat', payload, signal(), options)).rejects.toMatchObject({ code: 'interrupted' });
  expect(request).toHaveBeenCalledTimes(2);
});

it('重新解析已存网页回执时，报价证据沿用原始观察时间', async () => {
  const run = newPlanningRun(demoTrip().draft, 'page-receipt');
  const runtime = { run, save: async () => {} };
  const original = new ApiSession('planning', '读取网页', 'balanced', undefined, usage => { run.apiRun = usage; }, undefined, request, planningProviderReplay(runtime));
  const url = 'https://example.com/ticket';
  const page = { title: '双人体验票', content: '两人同场体验的预约门票每张80元。' };
  request.mockResolvedValue(page);
  await original.request('read_page', { url }, signal(), { stage: 'research' });
  const entry = Object.values(run.providerResponses!)[0];
  if ('unavailable' in entry) throw new Error('正常网页应可持久化');
  entry.observedAt = '2020-01-01T00:00:00.000Z';
  const restored = new ApiSession('planning', '网页接续', 'balanced', undefined, undefined, run.apiRun, request, planningProviderReplay(runtime));
  const research = new ResearchSession({ model: 'deepseek-flash', searchEnabled: true, apiPolicy: 'balanced', hasKey: true, hasAmapKey: false }, signal(), () => {}, undefined, restored);
  await expect(research.execute('open_page', { url, fresh: true })).resolves.toMatchObject({ title: page.title, queriedAt: entry.observedAt });
  expect(research.sources[0]).toMatchObject({ content: page.content, queriedAt: entry.observedAt });
  expect(factValidity(research.sources[0], 'price').fresh).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
});

it('单步恢复只采用原调用编号下的网页回执，同地址的另一操作不能借用它', async () => {
  const run = newPlanningRun(demoTrip().draft, 'tool-scoped-receipt');
  const runtime = { run, save: async () => {} };
  const original = new ApiSession('planning', '一次查票', 'balanced', undefined, usage => { run.apiRun = usage; }, undefined, request, planningProviderReplay(runtime));
  const id = crypto.randomUUID(), secondId = crypto.randomUUID();
  const url = 'https://example.com/tickets';
  const originalPage = { title: '第一轮票务', content: '双人票须同一场次入场。' };
  const refreshedPage = { title: '第二轮票务', content: '双人票须同日使用。' };
  request.mockResolvedValueOnce(originalPage).mockResolvedValueOnce(refreshedPage);
  await original.request('read_page', { url }, signal(), { stage: 'research', fresh: true, tool: { id, recovery: false } });
  await original.request('read_page', { url }, signal(), { stage: 'research', fresh: true, tool: { id: secondId, recovery: false } });
  const saved = planningRunSchema.parse(JSON.parse(JSON.stringify(run))) as typeof run;
  const replay = planningProviderReplay({ ...runtime, run: saved });
  const restored = new ApiSession('planning', '从第一轮接续', 'balanced', undefined, undefined, saved.apiRun, request, replay);
  await expect(restored.request('read_page', { url }, signal(), { stage: 'research', tool: { id: crypto.randomUUID(), recovery: true } })).rejects.toMatchObject({ code: 'interrupted' });
  await expect(restored.request('read_page', { url }, signal(), { stage: 'research', tool: { id, recovery: true } })).resolves.toEqual(originalPage);
  await expect(restored.request('read_page', { url }, signal(), { stage: 'research', tool: { id: secondId, recovery: true } })).resolves.toEqual(refreshedPage);
  expect(request).toHaveBeenCalledTimes(2);
  expect(usageTotals([restored.snapshot()])).toMatchObject({ services: 2, cached: 2 });
});

it('原调查只有拿到宿主确认未派发时才能用归还的额度继续同一调用', async () => {
  const run = newPlanningRun(demoTrip().draft, 'unused-host-permit');
  const id = crypto.randomUUID(), payload = { url: 'https://example.com/place' };
  const value = { content: '已核对到原地名' };
  const owner = { kind: 'desktop' as const, generation: 1 };
  const original = new ApiSession('planning', '网页意图', 'balanced', undefined, usage => {
    if (usage.calls[0].status === 'running' && usage.calls[0].dispatched) run.apiRun = usage;
  }, undefined, request, undefined, owner);
  request.mockResolvedValue(value);
  await original.request('read_page', payload, signal(), { stage: 'research', tool: { id, recovery: false } });
  const saved = run.apiRun!.calls[0];
  run.apiRun!.limits = { modelCalls: 1, serviceCalls: 1 };
  const proof = { kind: 'not_admitted' as const, id: saved.id, operation: 'read_page' as const, stage: 'research', digest: saved.requestDigest!, owner };
  const recovered = { run, save: async () => {}, hostReceipts: [proof] };
  const restored = new ApiSession('planning', '接续网页', 'balanced', undefined, undefined, run.apiRun, request, planningProviderReplay(recovered), { kind: 'desktop', generation: 2 });
  expect(restored.availableServices()).toBe(1);
  await expect(restored.request('read_page', payload, signal(), { stage: 'research', tool: { id: crypto.randomUUID(), recovery: true } })).rejects.toMatchObject({ code: 'interrupted' });
  await expect(restored.request('read_page', payload, signal(), { stage: 'research', tool: { id, recovery: true } })).resolves.toEqual(value);
  expect(usageTotals([restored.snapshot()]).services).toBe(1);
  expect(restored.snapshot().calls[0]).toMatchObject({ dispatched: false, failure: { outcome: 'not_completed' } });
});

it('执行器尚未写入行程检查点时，从宿主回复恢复原用量，不发第二次请求', async () => {
  const run = newPlanningRun(demoTrip().draft, 'recover-host-receipt');
  const payload = { model: 'deepseek-flash', round: 1 };
  const value = response({ title: '宿主已收到的模型回复' });
  request.mockResolvedValue(value);
  let pending: ReturnType<ApiSession['snapshot']> | undefined;
  const original = new ApiSession('planning', '意图写入后发送', 'balanced', undefined, usage => {
    if (usage.calls[0].status === 'running' && usage.calls[0].dispatched) pending = usage;
  });
  await original.request('chat', payload, signal(), { stage: 'booking-evidence' });
  run.apiRun = pending;
  const call = pending!.calls[0];
  const observedAtMs = Date.parse(call.startedAt) + 250;
  const host = { id: call.id, operation: 'chat' as const, stage: call.stage, digest: call.requestDigest!, observedAtMs, value };
  const replay = planningProviderReplay({ run, save: async () => {}, hostReceipts: [{ ...host, stage: 'research' }, host] });
  const continued = new ApiSession('planning', '从宿主恢复', 'balanced', undefined, undefined, run.apiRun, request, replay);
  await expect(continued.request('chat', payload, signal(), { stage: 'booking-evidence' })).resolves.toEqual(value);
  expect(continued.observationTime('chat', payload)).toBe(new Date(observedAtMs).toISOString());
  expect(continued.snapshot().calls[0]).toMatchObject({ id: call.id, status: 'success', durationMs: 250, inputTokens: 1000, outputTokens: 100 });
  expect(request).toHaveBeenCalledTimes(1);
});

it('最后一轮模型回复落盘后中断，恢复采用原轮次的输入、工具和回执', async () => {
  const run = newPlanningRun(demoTrip().draft, 'final-round-receipt');
  const runtime = { run, save: async () => {} };
  const update = (usage: ReturnType<ApiSession['snapshot']>) => { run.apiRun = usage; };
  const original = new ApiSession('planning', '最后一轮', 'balanced', undefined, update, undefined, request, planningProviderReplay(runtime));
  const args = { verified: true };
  request.mockResolvedValue({ ...response(), choices: [{ message: { tool_calls: [{ id: 'submit-1', type: 'function', function: { name: 'submit', arguments: JSON.stringify(args) } }] } }] });
  let submitted = false;
  const execute = vi.fn(async () => { submitted = true; return { accepted: true }; });
  const options = {
    settings: { model: 'deepseek-flash', searchEnabled: true, hasKey: true, hasAmapKey: false }, signal: signal(),
    messages: [{ role: 'system', content: '已确认的要求' }], tools: [{ type: 'function', function: { name: 'submit' } }],
    stage: 'booking-evidence', maxRounds: 1, finalToolName: 'submit', roundInstruction: (round: number) => `第${round}轮，仅允许提交`,
    remaining: () => submitted ? [] : ['待提交'], execute,
    checkpoint: async (state: AgentState) => {
      if (state.messages.some(message => message.role === 'assistant')) throw new Error('停止写入解析结果');
      run.bookingRules = { state };
    },
  };
  await expect(runToolAgent({ ...options, session: original })).rejects.toThrow('停止写入解析结果');
  expect(execute).not.toHaveBeenCalled();
  const saved = planningRunSchema.parse(JSON.parse(JSON.stringify(run))) as typeof run;
  expect(saved.bookingRules?.state?.pendingRound?.finalTool).toBe('submit');

  const resumed = new ApiSession('planning', '完成同一轮', 'balanced', undefined, undefined, saved.apiRun, request, planningProviderReplay({ ...runtime, run: saved }));
  const result = await runToolAgent({ ...options, session: resumed, resume: saved.bookingRules!.state, checkpoint: async () => {},
    messages: [{ role: 'system', content: '重建时出现的其他文本' }], roundInstruction: () => '重新编号后的轮次', tools: [] });
  expect(result).toMatchObject({ status: 'completed', round: 1, remaining: [] });
  expect(result.pendingRound).toBeUndefined();
  expect(execute).toHaveBeenCalledExactlyOnceWith('submit', args);
  expect(request).toHaveBeenCalledTimes(1);
});

it('超大回执可直接使用，检查点只保存缺失标记，恢复时避免再发同一请求', async () => {
  const run = newPlanningRun(demoTrip().draft, 'large-provider-receipt');
  const runtime = { run, save: async () => {} };
  const original = new ApiSession('planning', '回复超限', 'balanced', undefined, usage => { run.apiRun = usage; }, undefined, request, planningProviderReplay(runtime));
  const body = { content: 'x'.repeat(1_500_000) };
  request.mockResolvedValue(body);
  await expect(original.request('chat', {}, signal())).resolves.toBe(body);
  expect(Object.values(run.providerResponses!)).toEqual([{ unavailable: true }]);
  const restored = new ApiSession('planning', '超限后接续', 'balanced', undefined, undefined, run.apiRun, request, planningProviderReplay(runtime));
  await expect(restored.request('chat', {}, signal())).rejects.toThrow('回复无法从检查点恢复');
  expect(request).toHaveBeenCalledTimes(1);
});

it('服务未报告、非法计数与真实零值分别处理；缓存字段冲突不伪造命中率', () => {
  expect(parseReportedUsage({}).inputTokens).toBeNull();
  expect(parseReportedUsage({ usage: { prompt_tokens: 0, completion_tokens: 0 } })).toMatchObject({ inputTokens: 0, outputTokens: 0, cacheHitTokens: null });
  expect(parseReportedUsage({ usage: { prompt_tokens: -1, completion_tokens: '30' } })).toMatchObject({ inputTokens: null, outputTokens: null });
  expect(parseReportedUsage({ usage: { prompt_tokens: 100, completion_tokens: 2, prompt_cache_hit_tokens: 90, prompt_cache_miss_tokens: 40 } }).cacheHitTokens).toBeNull();
  expect(parseReportedUsage({ usage: { prompt_tokens: 100, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 70 } } }).cacheHitTokens).toBe(70);
});
it('模型实际返回用量、缓存命中和模型身份用于计费；未知模型不报告零费用', async () => {
  const session = new ApiSession('planning', '测试用量'); request.mockResolvedValue(response());
  await session.request('chat', { model: 'deepseek-flash' }, signal());
  request.mockResolvedValue({ ...response(), model: 'unknown-model' }); await session.request('chat', {}, signal());
  request.mockResolvedValue({ choices: [] }); await session.request('chat', {}, signal()); session.finish();
  const snapshot = session.snapshot(); snapshot.calls.forEach(c=>{ c.pricingAt='2026-10-27T00:00:00Z'; });
  const totals = usageTotals([snapshot]);
  expect(totals).toMatchObject({ modelCalls: 3, inputTokens: 2000, outputTokens: 200, hitTokens: 1200, unknownUsage: 1, unpricedModels: 2 });
  expect(totals.modelCost).toBe('0.000812');
  expect(apiRunSchema.parse(session.snapshot()).calls).toHaveLength(3);
});
it('并发相同只读查询只发起一次；记录本机复用，不占新服务额度', async () => {
  const session = new ApiSession('places', '并发复用'); request.mockResolvedValue({ pois: [] });
  await Promise.all([session.request('amap_poi', { city: '大同', keywords: '云冈石窟' }, signal()), session.request('amap_poi', { keywords: '云冈石窟', city: '大同' }, signal())]);
  expect(request).toHaveBeenCalledTimes(1); expect(usageTotals([session.snapshot()])).toMatchObject({ services: 1, cached: 1, modelCalls: 0 });
});
it('不同日期或城市的查询不混用，强制刷新后不返回旧缓存', async () => {
  const session = new ApiSession('planning', '查询范围'); request.mockResolvedValueOnce({ title: '旧' }).mockResolvedValue({ title: '新' });
  await session.request('read_page', { url: 'https://example.com/?date=1' }, signal());
  await session.request('read_page', { url: 'https://example.com/?date=2' }, signal());
  const fresh = await session.request('read_page', { url: 'https://example.com/?date=1' }, signal(), { fresh: true });
  expect(fresh).toEqual({ title: '新' });
  const next = await session.request('read_page', { url: 'https://example.com/?date=1' }, signal());
  expect(next).toEqual({ title: '新' }); expect(request).toHaveBeenCalledTimes(3);
});
it('所有模型子步骤共享同一额度；达到上限前不再发请求', async () => {
  const session = new ApiSession('planning', '共享额度', 'economy'); request.mockResolvedValue(response());
  for (let i = 0; i < 14; i++) await session.request('chat', {}, signal(), { stage: i % 2 ? 'places' : 'planning' });
  await expect(session.request('chat', {}, signal())).rejects.toThrow('14'); session.finish();
  expect(request).toHaveBeenCalledTimes(14); expect(session.run.status).toBe('limited');
});
it('自动分批结束后继续使用同一额度，完成一批不会重置计数', async () => {
  const session = new ApiSession('places', '分批共享', 'economy'); request.mockResolvedValue(response());
  for (let batch = 0; batch < 2; batch++) { for (let i = 0; i < 7; i++) await session.request('chat', {}, signal()); session.finish(); }
  expect(session.run.calls).toHaveLength(14);
  await expect(session.request('chat', {}, signal())).rejects.toThrow('14'); session.finish('failed');
  expect(session.run.status).toBe('limited'); expect(request).toHaveBeenCalledTimes(14);
});
it('调查不能挤占方案整理预留的调用机会', async () => {
  const session = new ApiSession('planning', '预留结果', 'economy'); session.reserveForResult(11); request.mockResolvedValue(response());
  for (let i = 0; i < 3; i++) await session.request('chat', {}, signal(), { stage: 'research' });
  await expect(session.request('chat', {}, signal())).rejects.toThrow('整理方案');
  for (let i = 0; i < 11; i++) await session.request('chat', {}, signal(), { essential: true });
  expect(request).toHaveBeenCalledTimes(14);
});
it('完全相同的失败查询最多两次，失败用量保留未知而不是零', async () => {
  const session = new ApiSession('places', '错误重试'); request.mockRejectedValue(new Error('网络中断'));
  for (let i = 0; i < 2; i++) await expect(session.request('amap_poi', { city: '大同' }, signal())).rejects.toThrow('网络');
  await expect(session.request('amap_poi', { city: '大同' }, signal())).rejects.toThrow('两次'); expect(request).toHaveBeenCalledTimes(2);
  expect(session.run.calls.every(call => call.status === 'error' && call.inputTokens === null)).toBe(true);
});
it('取消后仍收集已发出模型请求的用量，但拒绝采用结果', async () => {
  const controller = new AbortController(); let settle!: (value: unknown) => void;
  let markSent!: () => void;
  const sent = new Promise<void>(resolve => { markSent = resolve; });
  request.mockImplementation(() => new Promise(resolve => { settle = resolve; markSent(); }));
  const session = new ApiSession('planning', '取消后回执');
  const pending = session.request('chat', { model: 'deepseek-flash' }, controller.signal);
  await sent; controller.abort(); settle(response());
  await expect(pending).rejects.toThrow(); session.finish('cancelled');
  expect(session.run.status).toBe('cancelled'); expect(session.run.calls[0]).toMatchObject({ status: 'cancelled', inputTokens: 1000, outputTokens: 100 });
  expect(request.mock.calls[0][2]).toBeUndefined();
});
it('取消前不发送请求；本机复用可在服务额度用完后继续使用', async () => {
  const session = new ApiSession('routes', '服务额度', 'economy'); request.mockResolvedValue({ route: {} });
  const controller = new AbortController(); controller.abort();
  await expect(session.request('chat', {}, controller.signal)).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
  for (let i = 0; i < 30; i++) await session.request('amap_route', { id: i }, signal());
  await expect(session.request('amap_route', { id: 31 }, signal())).rejects.toThrow('30');
  await session.request('amap_route', { id: 0 }, signal()); expect(request).toHaveBeenCalledTimes(30);
});
it('外部服务用完后仍能使用预留模型额度整理资料，各自上限独立保留', async () => {
  const session = new ApiSession('planning', '服务耗尽后整理', 'economy'); session.reserveForResult(2); request.mockResolvedValue(response());
  for (let i = 0; i < 12; i++) await session.request('chat', { step: i }, signal());
  for (let i = 0; i < 30; i++) await session.request('read_page', { url: `https://example.com/${i}` }, signal());
  await expect(session.request('read_page', { url: 'https://example.com/extra' }, signal())).rejects.toThrow('30');
  const serviceLimitReason = session.run.limitReason;
  await expect(session.request('chat', { stage: 'research' }, signal())).rejects.toThrow('整理方案');
  await expect(session.request('chat', { stage: 'overview' }, signal(), { essential: true })).resolves.toEqual(response());
  expect(session.run.limitReason).toBe(serviceLimitReason);
  await session.request('read_page', { url: 'https://example.com/0' }, signal());
  await expect(session.request('read_page', { url: 'https://example.com/extra' }, signal())).rejects.toThrow('30');
  await session.request('chat', { stage: 'days' }, signal(), { essential: true });
  await expect(session.request('chat', { stage: 'extra' }, signal(), { essential: true })).rejects.toThrow('14');
  session.finish();
  expect(request).toHaveBeenCalledTimes(44);
  expect(usageTotals([session.snapshot()])).toMatchObject({ modelCalls: 14, services: 30, cached: 1 });
  expect(session.run.status).toBe('limited');
  expect(session.run.limitReason).toContain(serviceLimitReason);
  expect(session.run.limitReason).toContain('14');
  expect(apiRunSchema.safeParse(session.snapshot()).success).toBe(true);
});
it('模型额度用完不会挤占仍可用的外部服务额度', async () => {
  const session = new ApiSession('planning', '独立额度', 'economy'); request.mockResolvedValue(response());
  for (let i = 0; i < 14; i++) await session.request('chat', {}, signal());
  await expect(session.request('chat', {}, signal())).rejects.toThrow('14');
  await session.request('read_page', { url: 'https://example.com/' }, signal());
  session.finish();
  expect(request).toHaveBeenCalledTimes(15);
  expect(usageTotals([session.snapshot()])).toMatchObject({ modelCalls: 14, services: 1 });
  expect(session.run.status).toBe('limited');
});
it('只有已识别的 DeepSeek 有效搜索结果计入搜索估算，本机网页和高德不冒充模型费', async () => {
  const session = new ApiSession('planning', '服务费用');
  request.mockResolvedValueOnce({ provider: 'DeepSeek Search', results: [{ title: 'a' }] }).mockResolvedValueOnce({ provider: '公开网页搜索', results: [{ title: 'b' }] }).mockResolvedValueOnce({ provider: 'DeepSeek Search', results: [] }).mockResolvedValue({ content: '公开正文' });
  await session.request('search', { query: 'a' }, signal()); await session.request('search', { query: 'b' }, signal()); await session.request('search', { query: 'c' }, signal()); await session.request('read_page', { url: 'https://example.com/' }, signal());
  expect(usageTotals([session.snapshot()])).toMatchObject({ modelCalls: 0, services: 4, successfulSearches: 1, searchCost: '0.005' });
});
it('额度不足时仍返回已形成的方案和资料，用量随行程备份往返保留', async () => {
  const trip = demoTrip(), session = new ApiSession('planning', '额度不足仍交付', 'economy', 'metered-trip');
  const { days: _, ...overview } = trip.plan;
  request.mockResolvedValue(response(overview));
  for (let i = 0; i < 13; i++) await session.request('chat', { model: 'deepseek-flash' }, signal(), { essential: true });
  const result = await generateTrip(trip.draft, { model: 'deepseek-flash', searchEnabled: false, hasKey: true, hasAmapKey: false }, signal(), () => {}, undefined, undefined, session);
  expect(request).toHaveBeenCalledTimes(14); expect(result.id).toBe('metered-trip'); expect(result.plan.title).toBe(trip.plan.title); expect(result.plan.days).toHaveLength(3);
  expect(result.apiRuns?.[0].status).toBe('limited'); expect(parseSavedTrip(result).apiRuns).toEqual(result.apiRuns);
  const updated = session.snapshot(); updated.updatedAt = '2099-01-01T00:00:00.000Z';
  expect(mergeApiRuns([session.snapshot()], [updated])).toHaveLength(1);
});
