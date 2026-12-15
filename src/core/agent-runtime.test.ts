import { beforeEach, expect, it, vi } from 'vitest';
import { compactAgentMessages, runToolAgent, type AgentMessage, type AgentState } from './agent-harness';
import { ApiSession } from './api-session';
import { fallbackPlan, generateTrip, verifyBookingEvidence } from './agent';
import { demoTrip } from './demo';
import { checkpointRun, newPlanningRun, planningRunSchema, type PlanningRun, type RunPersistence } from './planning-run';
import { planningWorkRemaining } from './planning-context';
import { dateStepId, setPlanningStep } from './planning-steps';
import { ResearchSession } from './research';
import { factValidity } from './evidence-freshness';
import { resultWork, researchTasks } from './planning-tasks';
import { revalidateTrip } from './trip-validation';
import { bookingOptionSchema, type Settings, type Source } from './types';
import { confirmedReplan } from './trip-project';
import { tripDates } from './validation';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: false };
const signal = () => new AbortController().signal;
const call = (id: string, name = 'observe') => ({ id, type: 'function' as const, function: { name, arguments: '{}' } });
const response = (content: unknown, tool_calls?: ReturnType<typeof call>[], finish_reason = 'stop') => ({ choices: [{ finish_reason, message: { content: typeof content === 'string' ? content : JSON.stringify(content), tool_calls } }] });
beforeEach(() => { request.mockReset(); });

it.each(['failed', undefined] as const)('恢复 %s 总览时忽略旧界面留下的占位总览，保留已生成日期', async overviewStatus => {
  const trip = demoTrip(), original = newPlanningRun(trip.draft, 'failed-overview');
  const { days, ...overview } = trip.plan;
  const { days: _placeholders, ...fallback } = fallbackPlan(trip.draft, { sources: [], topics: new Map() }, '总览失败');
  original.overviewStatus = overviewStatus;
  original.overview = fallback;
  original.plan = { ...fallback, days };
  original.days = days;
  original.warnings = ['方案总览待完善：返回格式异常'];
  const run = planningRunSchema.parse(JSON.parse(JSON.stringify(original))) as PlanningRun;
  expect(planningWorkRemaining(run)).toEqual({ overview: true, dates: [] });

  request.mockResolvedValueOnce(response(overview));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, undefined, undefined, undefined, { run, save: async () => {} });
  expect(request).toHaveBeenCalledTimes(1);
  expect(result.id).toBe(run.tripId);
  expect(result.apiRuns?.[0].tripId).toBe(result.id);
  expect(result.plan.bookings.length).toBeGreaterThan(0);
  expect(result.checks.some(check => check.message.includes('方案总览待完善'))).toBe(false);
  expect(result.plan.days.map(day => [day.date, day.items.filter(item => item.category !== 'hotel')])).toEqual(days.map(day => [day.date, day.items.filter(item => item.category !== 'hotel')]));
  expect(planningWorkRemaining(run, result)).toEqual({ overview: false, dates: [] });
});

it('重试仍失败且每日安排齐全时保存本轮缺口，不报告整次规划完成', async () => {
  const trip = demoTrip(), run = newPlanningRun(trip.draft, 'still-incomplete');
  run.days = trip.plan.days;
  run.warnings = ['方案总览待完善：较早返回异常'];
  request.mockResolvedValueOnce(response(null));

  const result = await generateTrip(trip.draft, settings, signal(), () => {}, undefined, undefined, undefined, { run, save: async () => {} });
  expect(request).toHaveBeenCalledTimes(1);
  expect(result.apiRuns?.[0].status).toBe('failed');
  const stored = revalidateTrip(result);
  expect(stored.checks.filter(check => check.message.startsWith('方案总览待完善'))).toEqual([
    expect.objectContaining({ message: '方案总览待完善：方案总览不是有效对象，尚无法整理。' }),
  ]);
  expect(stored.status).toBe('needs_review');
  expect(planningWorkRemaining(run, result)).toEqual({ overview: true, dates: [] });
});

it('旧界面留下占位总览和一次未生成的日期时只续做这两项', async () => {
  const trip = demoTrip(), run = newPlanningRun(trip.draft, 'overview-and-one-date');
  const { days, ...overview } = trip.plan;
  const { days: _placeholders, ...fallback } = fallbackPlan(trip.draft, { sources: [], topics: new Map() }, '恢复旧任务');
  run.overview = fallback;
  run.overviewStatus = 'ready'; // An older resume had promoted the fallback.
  run.days = days;
  const pending = days.at(-1)!;
  run.warnings = [`${pending.date}安排待完善：本日编排失败，显示原安排`];
  expect(planningWorkRemaining(run)).toEqual({ overview: true, dates: [pending.date] });
  const revised = { ...pending, theme: '恢复后实际完成的安排' };
  request.mockResolvedValueOnce(response(overview)).mockResolvedValueOnce(response({ days: [revised] }));

  const result = await generateTrip(trip.draft, settings, signal(), () => {}, undefined, undefined, undefined, { run, save: async () => {} });
  expect(request).toHaveBeenCalledTimes(2);
  expect(result.plan.days.at(-1)?.theme).toBe(revised.theme);
  expect(result.plan.days.slice(0, -1).map(day => day.theme)).toEqual(days.slice(0, -1).map(day => day.theme));
  expect(result.checks.some(check => check.message.includes('本日编排失败'))).toBe(false);
  expect(planningWorkRemaining(run, result)).toEqual({ overview: false, dates: [] });
});

it('重建总览后只重编明确变更的日期，保留其余步骤和缺口', async () => {
  const trip = demoTrip(), run = newPlanningRun(trip.draft, 'scoped-timetable-replay');
  const snapshots: PlanningRun[] = [];
  const runtime = { run, save: async (snapshot: PlanningRun) => { snapshots.push(snapshot); } };
  const affected = trip.plan.days[1].date, chosen = trip.plan.bookings.find(booking => booking.category === 'transport')!;
  chosen.options = [bookingOptionSchema.parse({
    name: 'G131 二等座', selected: true, transportService: {
      mode: 'rail', serviceId: 'G131', fareClass: '二等座', departure: { date: affected, time: '09:00', station: '杭州东站' },
      arrival: { date: affected, time: '10:00', station: '绍兴北站' }, sourceId: 'unverified', quote: '仅用于测试步骤的明确适用日期',
    },
  })];
  request.mockResolvedValueOnce(response(trip.plan));
  await generateTrip(trip.draft, settings, signal(), () => {}, undefined, undefined, undefined, runtime);
  const before = structuredClone(run.steps!);
  expect(before.overview).toMatchObject({ status: 'passed', attempts: 1 });
  expect(Object.values(before).filter(step => step?.id.startsWith('date:'))).toHaveLength(3);

  run.overviewStatus = 'failed';
  setPlanningStep(run, 'overview', { status: 'failed', inputFingerprint: before.overview!.inputFingerprint, reason: '继续核对总览' });
  run.warnings = [...(run.warnings || []), '首日车站内接驳仍需核对'];
  const overview = structuredClone(run.overview!);
  overview.summary += '已核对总览';
  overview.bookings.find(booking => booking.id === chosen.id)!.options[0].transportService!.departure.time = '09:20';
  const replacement = { ...trip.plan.days[1], theme: '重新生成的第二日' };

  request.mockReset();
  request.mockResolvedValueOnce(response(overview)).mockResolvedValueOnce(response({ days: [replacement] }));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, undefined, undefined, undefined, runtime);
  expect(request).toHaveBeenCalledTimes(2);
  expect(result.plan.days[1].theme).toBe(replacement.theme);
  expect(result.checks).toContainEqual(expect.objectContaining({ message: '首日车站内接驳仍需核对' }));
  expect(run.steps?.[dateStepId(trip.plan.days[0].date)]).toEqual(before[dateStepId(trip.plan.days[0].date)]);
  expect(run.steps?.[dateStepId(trip.plan.days[2].date)]).toEqual(before[dateStepId(trip.plan.days[2].date)]);
  expect(run.steps?.[dateStepId(affected)]).toMatchObject({ attempts: 1, status: 'passed' });
  expect(snapshots.some(snapshot => snapshot.steps?.[dateStepId(affected)]?.status === 'running' &&
    snapshot.steps?.[dateStepId(affected)]?.priorOutput?.outputId === before[dateStepId(affected)]?.outputId)).toBe(true);
});

it('总览响应已落盘而后续核对中断时，继续核对原响应', async () => {
  const trip = demoTrip(), run = newPlanningRun(trip.draft, 'overview-response-durable');
  const { days, ...overview } = trip.plan;
  run.days = days;
  let receipt: PlanningRun | undefined;
  request.mockResolvedValueOnce(response(overview));
  await expect(generateTrip(trip.draft, settings, signal(), () => {}, undefined, undefined, undefined, {
    run, save: async snapshot => {
      if (snapshot.steps?.overview?.status === 'running' && snapshot.overviewStatus === 'ready') {
        receipt = snapshot;
        throw new Error('写入回执中断');
      }
    },
  })).rejects.toThrow('写入回执中断');
  expect(receipt?.overview?.title).toBe(overview.title);
  const recovered = planningRunSchema.parse(JSON.parse(JSON.stringify(receipt))) as PlanningRun;
  request.mockReset();
  const restored = await generateTrip(trip.draft, settings, signal(), () => {}, undefined, undefined, undefined, { run: recovered, save: async () => {} });
  expect(request).not.toHaveBeenCalled();
  expect(restored.plan.days.map(day => day.theme)).toEqual(days.map(day => day.theme));
  expect(recovered.steps?.overview).toMatchObject({ status: 'passed', attempts: 1 });
});

it('未发布项目改版后只重新生成变更时窗的日期并在新任务保存原始溯源', async () => {
  const trip = demoTrip(), tripId = 'initial-journey';
  const original = newPlanningRun(trip.draft, 'archived-initial-plan', undefined, undefined, { tripId, specVersion: 1 });
  request.mockResolvedValueOnce(response(trip.plan));
  await generateTrip(trip.draft, settings, signal(), () => {}, undefined, undefined, undefined, { run: original, save: async () => {} });
  const old = structuredClone(original);
  const revisedDraft = { ...trip.draft, startTime: trip.draft.startTime === '09:00' ? '08:50' : '09:00' };
  const run = newPlanningRun(revisedDraft, 'new-initial-plan', undefined, undefined, { tripId, specVersion: 2 });
  run.reuseFromRunId = original.id;
  const replacement = { ...trip.plan.days[0], theme: '按当前需求重新编排的首日' };
  request.mockReset();
  request.mockResolvedValueOnce(response(original.overview)).mockResolvedValueOnce(response({ days: [replacement] }));

  const result = await generateTrip(revisedDraft, settings, signal(), () => {}, undefined, undefined, undefined, {
    run, reuse: original, save: async () => {},
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(result.draft.startTime).toBe(revisedDraft.startTime);
  expect(result.plan.days.map(day => day.theme)).toEqual([replacement.theme, ...trip.plan.days.slice(1).map(day => day.theme)]);
  expect(run.steps?.[dateStepId(replacement.date)]).toMatchObject({ status: 'passed', attempts: 1 });
  for (const day of trip.plan.days.slice(1)) {
    expect(run.steps?.[dateStepId(day.date)]).toMatchObject({ status: 'passed', attempts: 0,
      reusedFrom: { runId: original.id, specVersion: 1, outputId: original.steps?.[dateStepId(day.date)]?.outputId } });
  }
  expect(run.specVersion).toBe(2);
  expect(run.submission).toBeUndefined();
  expect(result.checks).toContainEqual(expect.objectContaining({ code: 'external_planning_reuse', severity: 'info' }));
  expect(original).toEqual(old);

  // Reconfirming the original input at a later version can reuse the exact
  // overview as well as the dates. It still belongs to a separate run.
  const identical = newPlanningRun(trip.draft, 'reconfirmed-initial-plan', undefined, undefined, { tripId, specVersion: 3 });
  identical.reuseFromRunId = original.id;
  request.mockReset();
  await generateTrip(trip.draft, settings, signal(), () => {}, undefined, undefined, undefined, { run: identical, reuse: original, save: async () => {} });
  expect(request).not.toHaveBeenCalled();
  expect(identical.steps?.overview).toMatchObject({ status: 'passed', attempts: 0, reusedFrom: { runId: original.id, specVersion: 1 } });
});

it('按已确认的新时窗重编定稿方案首日，保留后两日并记录正式版本来源', async () => {
  const sample = demoTrip();
  request.mockResolvedValueOnce(response(sample.plan));
  const previous = await generateTrip(sample.draft, settings, signal(), () => {});
  const before = structuredClone(previous);
  const draft = { ...previous.draft, startTime: '09:15' };
  const change = confirmedReplan(draft);
  const run = newPlanningRun(draft, 'refresh-published', previous, change.request, { tripId: previous.id, specVersion: 3 });
  run.confirmedBase = { planRevision: 7, specVersion: 2 };
  run.adjustment = change;
  const [first, ...unchanged] = previous.plan.days;
  const replacement = { ...structuredClone(first), theme: '按确认的新时段出发' };
  replacement.items[0].start = draft.startTime;
  const speculative = structuredClone(previous.plan);
  speculative.days.forEach(day => { day.theme = '总览中额外返回的草案'; });
  const snapshots: PlanningRun[] = [];
  request.mockReset().mockResolvedValueOnce(response(speculative)).mockResolvedValueOnce(response({ days: [replacement] }))
    .mockResolvedValueOnce(response({ applied: true, issues: [] }));
  const actual = await generateTrip(draft, settings, signal(), () => {}, previous, change.request, undefined, {
    run, save: async snapshot => { snapshots.push(planningRunSchema.parse(JSON.parse(JSON.stringify(snapshot))) as PlanningRun); },
  });
  expect(request).toHaveBeenCalledTimes(3);
  const datePrompt = request.mock.calls[1][1].messages.at(-1).content;
  expect(datePrompt).toContain(`只输出${first.date}的每日行程JSON`);
  expect(actual.lastAdjustment?.disposition).toBe('committed');
  expect(actual.plan.days.slice(1)).toEqual(unchanged);
  expect(actual.plan.days[0].items[0].start).toBe(draft.startTime);
  expect(actual.checks).toContainEqual(expect.objectContaining({ code: 'published_planning_reuse' }));
  for (const day of unchanged) expect(snapshots.at(-1)?.steps?.[dateStepId(day.date)]).toMatchObject({
    status: 'passed', attempts: 0, reusedFrom: { planRevision: 7, specVersion: 2 },
  });
  expect(previous).toEqual(before);
});

it('正式行程延长后，只向模型请求原末日和新增日', async () => {
  const sample = demoTrip();
  sample.draft.notes = '这趟旅行住在朋友家，住宿自理。';
  sample.plan.stay = { area: '朋友家', reason: '由旅行者确认自行安排住宿。', nightlyBudget: null, nights: 0 };
  sample.plan.bookings = [];
  sample.plan.budget = sample.plan.budget.filter(row => row.category !== '住宿');
  for (const day of sample.plan.days) day.items = [{ ...day.items[3], category: 'rest', title: '在杭州市区休息', location: '杭州市区', start: '14:00', end: '15:00', sourceIds: [] }];
  request.mockResolvedValueOnce(response(sample.plan));
  const previous = await generateTrip(sample.draft, settings, signal(), () => {});
  const [first, middle, last] = previous.plan.days;
  const endDate = new Date(Date.parse(`${last.date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const draft = { ...previous.draft, endDate };
  const change = confirmedReplan(draft);
  const run = newPlanningRun(draft, 'extend-published', previous, change.request, { tripId: previous.id, specVersion: 3 });
  run.confirmedBase = { planRevision: 7, specVersion: 2 };
  run.adjustment = change;
  const { days: _days, ...overview } = previous.plan;
  const oldLast = { ...structuredClone(last), theme: '延长后调整原末日' };
  const newLast = { ...structuredClone(last), date: endDate, theme: '延长后新增的末日' };
  request.mockReset().mockResolvedValueOnce(response(overview)).mockResolvedValueOnce(response({ days: [oldLast, newLast] }))
    .mockResolvedValueOnce(response({ applied: true, issues: [] }));
  const actual = await generateTrip(draft, settings, signal(), () => {}, previous, change.request, undefined, { run, save: async () => {} });
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[1][1].messages.at(-1).content).toContain(`只输出${last.date}、${endDate}的每日行程JSON`);
  expect(actual.lastAdjustment?.disposition).toBe('committed');
  expect(actual.plan.days.map(day => day.date)).toEqual(tripDates(draft));
  expect(actual.plan.days.slice(0, 2)).toEqual([first, middle]);
  for (const day of [first, middle]) expect(run.steps?.[dateStepId(day.date)]).toMatchObject({ attempts: 0, reusedFrom: { planRevision: 7 } });
  for (const date of [last.date, endDate]) expect(run.steps?.[dateStepId(date)]).toMatchObject({ attempts: 1, reusedFrom: undefined });
});

it('调查工具额度耗尽仍能提交并纠错，不再执行外部调查', async () => {
  request.mockResolvedValueOnce(response('', [call('read')]))
    .mockResolvedValueOnce(response('', [call('bad', 'deliver')]))
    .mockResolvedValueOnce(response('', [call('good', 'deliver')]));
  let done = false, submissions = 0;
  const execute = vi.fn(async (name: string) => {
    if (name === 'deliver') { submissions++; if (submissions === 1) return { error: '引用不属于该酒店' }; done = true; }
    return { accepted: true };
  });
  const result = await runToolAgent({ settings, signal: signal(), messages: [],
    tools: [{ type: 'function', function: { name: 'observe' } }, { type: 'function', function: { name: 'deliver' } }],
    execute, remaining: () => done ? [] : ['hotel'], maxCalls: 1, maxRounds: 6, finalToolName: 'deliver', finalToolRounds: 2 });
  expect(result.status).toBe('completed'); expect(submissions).toBe(2);
  expect(execute.mock.calls.map(args => args[0])).toEqual(['observe', 'deliver', 'deliver']);
  expect(request.mock.calls[1][1].tool_choice.function.name).toBe('deliver');
});

it('收尾反复失败只使用限定纠错轮，不无限增加模型调用', async () => {
  request.mockResolvedValue(response('', [call('bad', 'deliver')]));
  const result = await runToolAgent({ settings, signal: signal(), messages: [], tools: [{ type: 'function', function: { name: 'deliver' } }],
    execute: async () => ({ error: '缺少证据' }), remaining: () => ['hotel'], maxCalls: 0, maxRounds: 8, finalToolName: 'deliver', finalToolRounds: 2 });
  expect(result.status).toBe('limited'); expect(request).toHaveBeenCalledTimes(2);
});

it('调查时限到达后可直接提交已有事实', async () => {
  let done = false; request.mockResolvedValue(response('', [call('ok', 'deliver')]));
  const result = await runToolAgent({ settings, signal: signal(), messages: [], tools: [{ type: 'function', function: { name: 'deliver' } }],
    execute: async () => { done = true; return { accepted: true }; }, remaining: () => done ? [] : ['hotel'], maxElapsedMs: 0, finalToolName: 'deliver' });
  expect(result.status).toBe('completed'); expect(request).toHaveBeenCalledTimes(1);
});

it('显式只读工具有限并发，后续变更工具等待全部读操作返回', async () => {
  request.mockResolvedValueOnce(response('', [call('a','read_a'),call('b','read_b'),call('c','commit')]));
  let done = false, active = 0, maximum = 0, reads = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const result = await runToolAgent({ settings,signal:signal(),messages:[],tools:[],remaining:()=>done ? [] : ['target'],readOnlyTools:['read_a','read_b'],concurrency:2,
    execute:async name => {
      if (name === 'commit') { expect(reads).toBe(2); expect(active).toBe(0); done = true; return {accepted:true}; }
      active++; maximum = Math.max(maximum,active); if (active === 2) release(); await barrier; active--; reads++; return {facts:name};
    },
  });
  expect(maximum).toBe(2); expect(result.status).toBe('completed'); expect(result.messages.filter(message=>message.role==='tool')).toHaveLength(3);
});

it('输入超过最终请求上限时在发出模型请求之前保留失败状态', async () => {
  const result = await runToolAgent({settings,signal:signal(),messages:[{role:'user',content:'超大资料'.repeat(100)}],tools:[],remaining:()=>['target'],execute:async()=>({}),maxInputChars:200});
  expect(request).not.toHaveBeenCalled(); expect(result.status).toBe('failed'); expect(result.error?.code).toBe('limit');
});

it('裸error工具结果归一化成失败回执，不能产生成功事件', async () => {
  request.mockResolvedValueOnce(response('',[call('a')])).mockResolvedValueOnce(response('停止调查'));
  const result = await runToolAgent({settings,signal:signal(),messages:[],tools:[],remaining:()=>['target'],execute:async()=>({error:'服务未完成'}),finishPolicy:'text'});
  expect(result.events[0].status).toBe('error'); expect(JSON.parse(result.messages.find(message=>message.role==='tool')!.content!)).toMatchObject({failed:true});
});

it('只累加实际处理目标的尝试次数，未处理目标不虚增', async () => {
  const todo = new Set(['a','b']); request.mockResolvedValueOnce(response('',[call('a')]));
  const result = await runToolAgent({settings,signal:signal(),messages:[],tools:[],remaining:()=>[...todo],taskIds:()=>['a'],maxRounds:1,execute:async()=>{todo.delete('a');return {accepted:true};}});
  expect(result.tasks.find(task=>task.id==='a')).toMatchObject({attempts:1,status:'completed'});
  expect(result.tasks.find(task=>task.id==='b')).toMatchObject({attempts:0,status:'blocked'}); expect(result.status).toBe('limited');
});

it('预留提交和纠错轮，收尾期间即使模型仍要求调查也不再派发工具', async () => {
  request.mockResolvedValueOnce(response('', [call('read')])).mockResolvedValueOnce(response('', [call('ignored')])).mockResolvedValueOnce(response('', [call('submit', 'deliver')]));
  let done = false;
  const execute = vi.fn(async (name: string) => { if (name === 'deliver') done = true; return { ok: true }; });
  const result = await runToolAgent({ settings, signal: signal(), messages: [], tools: [{ type: 'function', function: { name: 'observe' } }, { type: 'function', function: { name: 'deliver' } }], execute, remaining: () => done ? [] : ['task'], maxRounds: 3, finalToolName: 'deliver', finalToolRounds: 2 });
  expect(result.status).toBe('completed');
  expect(execute.mock.calls.map(call => call[0])).toEqual(['observe', 'deliver']);
  expect(request.mock.calls[1][1].tools).toEqual([{ type: 'function', function: { name: 'deliver' } }]);
  expect(request.mock.calls[2][1].tool_choice.function.name).toBe('deliver');
});

it('截断的回复即使包含有效工具参数也不执行，下一轮可正常完成', async () => {
  request.mockResolvedValueOnce(response('', [call('truncated')], 'length')).mockResolvedValueOnce(response('', [call('valid')]));
  let done = false; const execute = vi.fn(async () => { done = true; return { accepted: true }; });
  const result = await runToolAgent({ settings, signal: signal(), messages: [], tools: [], execute, remaining: () => done ? [] : ['target'] });
  expect(execute).toHaveBeenCalledTimes(1); expect(result.status).toBe('completed'); expect(result.messages.some(message => message.tool_call_id === 'truncated')).toBe(false);
});

it('明确的429只重试一次，每次都计量；网络回执丢失不会自动重发', async () => {
  request.mockRejectedValueOnce({ status: 429, error: '限流', retryAfter: 0 }).mockResolvedValueOnce(response('调查结束'));
  const session = new ApiSession('planning', '重试计量');
  const result = await runToolAgent({ settings, signal: signal(), session, messages: [], tools: [], execute: vi.fn(), remaining: () => ['task'], finishPolicy: 'text' });
  expect(result.notes).toBe('调查结束'); expect(session.run.calls).toHaveLength(2); expect(session.run.calls[0].failure).toMatchObject({ outcome: 'not_completed', retryable: true });
  request.mockReset().mockRejectedValue(new Error('网络超时'));
  const failed = await runToolAgent({ settings, signal: signal(), messages: [], tools: [], execute: vi.fn(), remaining: () => ['task'] });
  expect(request).toHaveBeenCalledTimes(1); expect(failed.error).toMatchObject({ outcome: 'unknown', retryable: false });
});

it('后续模型请求失败仍返回已完成事件与任务，工具返回undefined有明确协议错误', async () => {
  request.mockResolvedValueOnce(response('', [call('one')])).mockRejectedValue(new Error('网络中断'));
  const result = await runToolAgent({ settings, signal: signal(), messages: [], tools: [], execute: async () => undefined, remaining: () => ['task'] });
  expect(result.events).toHaveLength(1); expect(result.events[0].status).toBe('error');
  const wire = JSON.parse(result.messages.find(message => message.role === 'tool')!.content!);
  expect(wire).toMatchObject({ failed: true }); expect(wire.error).toContain('可序列化'); expect(result.status).toBe('failed');
});

it('从工具执行中间恢复时补全未知回执，不盲目执行原调用', async () => {
  const saved: AgentState = { messages: [{ role: 'assistant', tool_calls: [call('pending')] }], events: [], tasks: [], calls: 1, round: 1, status: 'running', notes: '' };
  request.mockResolvedValue(response('基于已有资料结束'));
  const execute = vi.fn();
  await runToolAgent({ settings, signal: signal(), messages: [], tools: [], execute, remaining: () => ['task'], resume: saved, finishPolicy: 'text' });
  expect(execute).not.toHaveBeenCalled();
  expect(JSON.parse(request.mock.calls[0][1].messages.find((message: AgentMessage) => message.tool_call_id === 'pending').content)).toMatchObject({ code: 'interrupted', outcome: 'unknown' });
});

it('恢复并行组只补全之前开始的只读查询，保留已有回执并跳过本地写入', async () => {
  const completed = { ...call('finished'), function: { name: 'open_page', arguments: '{}' } };
  const pending = { ...call('pending'), function: { name: 'open_page', arguments: '{"url":"https://example.com"}' } };
  const localWrite = { ...call('write'), function: { name: 'change_budget', arguments: '{}' } };
  const pendingId = crypto.randomUUID();
  const saved: AgentState = { messages: [{ role: 'assistant', tool_calls: [completed, pending, localWrite] }, { role: 'tool', tool_call_id: completed.id, content: '{"done":true}' }],
    events: [{ id: pendingId, tool: 'open_page', title: '网页调查', detail: pending.function.arguments, status: 'running', startedAt: new Date().toISOString(), initiatedBy: 'agent' }],
    pendingTools: [{ callId: pending.id, eventId: pendingId }], tasks: [], calls: 2, round: 1, status: 'running', notes: '' };
  request.mockResolvedValue(response('从原回执继续'));
  const execute = vi.fn(async () => ({ sourceId: 'S12' }));
  const state = await runToolAgent({ settings, signal: signal(), messages: [], tools: [], execute, recoverableTools: ['open_page'], remaining: () => ['task'], resume: saved, finishPolicy: 'text' });
  expect(execute).toHaveBeenCalledExactlyOnceWith('open_page', { url: 'https://example.com' }, { id: pendingId, recovery: true });
  expect(state.calls).toBe(2);
  expect(state.pendingTools).toBeUndefined();
  expect(state.events).toMatchObject([{ id: pendingId, status: 'success' }]);
  expect(state.messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content!))).toMatchObject([{ done: true }, { sourceId: 'S12' }, { code: 'interrupted' }]);
});

it('工具额度中途耗尽仍为整组调用返回回执，不留下孤立调用或越额度执行', async () => {
  request.mockResolvedValueOnce(response('', [call('first'), call('second')]));
  const execute = vi.fn(async () => ({ ok: true }));
  const result = await runToolAgent({ settings, signal: signal(), messages: [], tools: [], execute, remaining: () => ['task'], maxCalls: 1 });
  expect(execute).toHaveBeenCalledTimes(1); expect(result.messages.filter(message => message.role === 'tool').map(message => message.tool_call_id)).toEqual(['first', 'second']);
  expect(JSON.parse(result.messages.at(-1)!.content!)).toMatchObject({ code: 'limit', failed: true, outcome: 'not_completed' });
});

it('上下文压缩保留工具调用与回执成组，原始全文仍由资料库提供', () => {
  const messages: AgentMessage[] = [{ role: 'system', content: '保留用户约束' }, { role: 'user', content: '日期与预算' }];
  for (let i = 0; i < 12; i++) messages.push({ role: 'assistant', tool_calls: [call(String(i))] }, { role: 'tool', tool_call_id: String(i), content: '正文'.repeat(6000) });
  const compacted = compactAgentMessages(messages, 'S1 已读；目标预算1500元');
  expect(JSON.stringify(compacted).length).toBeLessThan(42000); expect(compacted[0].content).toBe('保留用户约束');
  const ids = new Set(compacted.flatMap(message => message.tool_calls?.map(tool => tool.id) || []));
  expect(compacted.filter(message => message.role === 'tool').every(message => ids.has(message.tool_call_id!))).toBe(true);
});

it('外发前必须成功落盘，保存失败不会发送付费请求', async () => {
  request.mockResolvedValue(response('ok')); let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); let first = true;
  const session = new ApiSession('planning', '先落盘', 'balanced', undefined, () => { if (first) { first = false; return gate; } });
  const pending = session.request('chat', {}, signal()); expect(request).not.toHaveBeenCalled(); release(); await pending; expect(request).toHaveBeenCalledTimes(1);
  request.mockClear(); const blocked = new ApiSession('planning', '磁盘错误', 'balanced', undefined, async () => { throw new Error('磁盘不可写'); });
  await expect(blocked.request('chat', {}, signal())).rejects.toThrow('磁盘不可写'); expect(request).not.toHaveBeenCalled(); expect(blocked.run.calls[0].failure?.outcome).toBe('not_completed');
});

it('规划在前两天落盘后中断，重启只生成缺失一天，并沿用原额度', async () => {
  const trip = demoTrip(), controller = new AbortController(), run = newPlanningRun(trip.draft, 'recovery-test');
  let disk: PlanningRun = structuredClone(run), interrupted = false;
  const runtime: RunPersistence = { run, save: async value => { disk = structuredClone(value); if (!interrupted && value.days?.length === 2) { interrupted = true; controller.abort(); } } };
  const session = new ApiSession('planning', '恢复测试', 'economy', 'recovered-trip', async usage => { run.apiRun = usage; await checkpointRun(runtime); });
  const { days, ...overview } = trip.plan;
  request.mockResolvedValueOnce(response(overview)).mockResolvedValueOnce(response({ days: days.slice(0, 2) }));
  await expect(generateTrip(trip.draft, settings, controller.signal, () => {}, undefined, undefined, session, runtime)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
  const saved = planningRunSchema.parse(disk) as PlanningRun; expect(saved.days).toHaveLength(2);
  const restored = new ApiSession('planning', '恢复测试', 'thorough', 'recovered-trip', undefined, saved.apiRun);
  expect(restored.limits.modelCalls).toBe(14);
  request.mockResolvedValueOnce(response({ days: days.slice(2) }));
  const result = await generateTrip(trip.draft, settings, signal(), () => {}, undefined, undefined, restored, { run: saved, save: async () => {} });
  expect(request).toHaveBeenCalledTimes(3); expect(result.plan.days.map(day => day.date)).toEqual(days.map(day => day.date));
  expect(result.apiRuns?.[0].calls).toHaveLength(3); expect(result.plan.bookings.length).toBeGreaterThan(0);
});

it('完整结果作为检查点恢复时保留界面依赖的核对记录', () => {
  const trip = demoTrip(), run = newPlanningRun(trip.draft, 'complete-result'); run.result = trip;
  expect(planningRunSchema.parse(JSON.parse(JSON.stringify(run))).result?.checks).toEqual(trip.checks);
});

it('落盘等待期间取消不发送请求，长需求在压缩后完整保留', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let first = true;
  const controller = new AbortController();
  const session = new ApiSession('planning', '取消竞态', 'balanced', undefined, () => { if (first) { first = false; return gate; } });
  const pending = session.request('chat', {}, controller.signal); controller.abort(); release();
  await expect(pending).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
  const requirement = '预算与日期不变。'.repeat(3000) + '末日必须晚上八点前到家';
  const messages: AgentMessage[] = [{ role: 'user', content: requirement }, { role: 'assistant', tool_calls: [call('a')] }, { role: 'tool', tool_call_id: 'a', content: '正文'.repeat(15000) }];
  expect(compactAgentMessages(messages, '来源目录')[0].content).toBe(requirement);
});

it('过期价格不会当作当前报价，旧坐标仍可复用；日期适用不能由模型自称', () => {
  const source: Source = { id: 'S1', title: '酒店', url: 'https://hotels.ctrip.com/hotels/1.html', queriedAt: new Date(Date.now() - 30 * 86400000).toISOString(), kind: 'web', state: 'read', excerpt: '', content: '高级大床房 ￥296 免费取消' };
  const plan = demoTrip().plan, option = plan.bookings.find(booking => booking.category === 'hotel')!.options[0]; Object.assign(option, { name: '高级大床房', price: 296, priceType: 'page', sourceIds: ['S1'], evidence: '高级大床房 ￥296 免费取消', appliesTo: '已核实本次日期' });
  verifyBookingEvidence(plan, [source], new Set([source.url]), demoTrip().draft);
  expect(option.priceType).toBe('estimate'); expect(option.priceScope).toBe('stale_reference'); expect(factValidity(source, 'coordinates').fresh).toBe(true);
  source.queriedAt = new Date().toISOString(); Object.assign(option, { priceType: 'page', evidence: source.content });
  verifyBookingEvidence(plan, [source], new Set([source.url]), demoTrip().draft);
  expect(option.priceScope).toBe('page_reference'); expect(option.appliesTo).not.toContain('已核实');
});

it('过期网页会重读，恢复的已完成搜索不会再次发起；途经任务不截断', async () => {
  const research = new ResearchSession({ ...settings, searchEnabled: true }, signal(), () => {});
  research.sources = [{ id: 'S1', title: '酒店', url: 'https://hotels.ctrip.com/hotels/1.html', queriedAt: '2020-01-01T00:00:00.000Z', kind: 'web', state: 'read', excerpt: '', content: '旧房价 100元' }];
  request.mockResolvedValueOnce({ title: '酒店', content: '新房价 200元', links: [] });
  const reread = await research.execute('open_page', { url: research.sources[0].url }) as { sourceId: string };
  expect(request).toHaveBeenCalledTimes(1); expect(research.sources[0].content).toBe('旧房价 100元');
  expect(reread.sourceId).not.toBe('S1'); expect(research.sources.find(source => source.id === reread.sourceId)?.content).toContain('200');
  request.mockResolvedValueOnce({ results: [] }); await research.execute('web_search', { query: '查询景区', topic: 'ticket' });
  const copy = new ResearchSession({ ...settings, searchEnabled: true }, signal(), () => {}); copy.completedCalls = structuredClone(research.completedCalls);
  await copy.execute('web_search', { query: '查询景区', topic: 'ticket' }); expect(request).toHaveBeenCalledTimes(2);
  const tasks = researchTasks({ ...demoTrip().draft, waypoints: Array.from({ length: 20 }, (_, i) => `城市${i}`) }, 2, { ...settings, searchEnabled: true });
  expect(tasks.some(task => task.id === 'hotel:城市19')).toBe(true);
  expect(resultWork(['1', '2', '3'], ['1', '2'], true, false)).toEqual(['days:3', 'plan-consistency-if-needed']);
});
