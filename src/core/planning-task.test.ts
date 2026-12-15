import { expect, it, vi } from 'vitest';
import { generateTrip } from './agent';
import { ApiSession } from './api-session';
import { demoTrip } from './demo';
import { prepareTripMap } from './map-plan';
import { newPlanningRun, planningRunSchema, type PlanningRun } from './planning-run';
import { executePlanningTask, restorePlanningWork } from './planning-task';
import { adjustmentCommitIssues, protectedScheduleConflicts } from './adjustment-transaction';
import { confirmedReplan } from './trip-project';
import { sixDayHotelSwitch, sixDayTrip } from './test-fixtures/six-day-trip';

vi.mock('./agent', () => ({ generateTrip: vi.fn() }));
vi.mock('./map-plan', async importOriginal => ({ ...await importOriginal<typeof import('./map-plan')>(), prepareTripMap: vi.fn() }));

it('恢复在地图阶段中断的任务时复用已生成方案，再保存地图后的提交草案', async () => {
  const trip = demoTrip();
  const run = newPlanningRun(trip.draft, 'mapping-task');
  trip.id = run.tripId!;
  run.result = structuredClone(trip);
  run.resultPhase = 'mapping';
  run.revision = 3;
  const recovered = planningRunSchema.parse(JSON.parse(JSON.stringify(run))) as PlanningRun;
  restorePlanningWork(recovered);
  const mapped = { ...trip, mapPreparation: { preparedAt: trip.updatedAt, status: 'ready' as const, missingPlaces: [], missingRoutes: 0, message: '已有位置已核对' } };
  vi.mocked(prepareTripMap).mockResolvedValue(mapped);

  await executePlanningTask({
    runtime: { run: recovered, save: async () => {} }, requirements: trip.draft,
    settings: { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: false },
    signal: new AbortController().signal, progress: () => {},
    session: new ApiSession('planning', trip.plan.title), base: null,
  });
  expect(generateTrip).not.toHaveBeenCalled();
  expect(prepareTripMap).toHaveBeenCalledTimes(1);
  expect(recovered.resultPhase).toBe('checked');
  expect(recovered.result?.mapPreparation).toEqual(mapped.mapPreparation);
  expect(recovered.steps?.verify).toMatchObject({ status: 'passed', attempts: 1, dependsOn: ['overview'] });
  expect(recovered.submission?.baseUpdatedAt).toBeNull();
  expect(recovered.revision).toBeGreaterThan(3);
});

it('正常调整生成结束后先写待采用草案，保留原行程', async () => {
  const previous = demoTrip();
  const changed = structuredClone(previous);
  const run = newPlanningRun(previous.draft, 'review-task', previous, '缩短第二天的交通安排');
  changed.plan.days[1].items[0].end = '09:45';
  changed.lastAdjustment = {
    title: '缩短交通安排', instruction: '调整时段', requestedAt: changed.updatedAt,
    operation: 'itinerary', status: 'applied', disposition: 'committed', beforeTotal: 0, afterTotal: 0,
    changes: ['第二天到达时间提前'], issues: [],
  };
  vi.mocked(generateTrip).mockResolvedValueOnce(changed);
  vi.mocked(prepareTripMap).mockResolvedValueOnce(changed);
  const snapshots: PlanningRun[] = [];

  await executePlanningTask({
    runtime: { run, save: async snapshot => { snapshots.push(snapshot); } }, requirements: previous.draft,
    settings: { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: false },
    signal: new AbortController().signal, progress: () => {},
    session: new ApiSession('adjustment', changed.plan.title), base: previous.updatedAt,
  });
  expect(snapshots.at(-1)?.submission).toMatchObject({ review: 'pending', baseUpdatedAt: previous.updatedAt });
  expect(snapshots.at(-1)?.result?.plan.days[1].items[0].end).toBe('09:45');
  expect(snapshots.at(-1)?.previous?.plan).toEqual(previous.plan);
});

it('已确认改期排除一笔实付夜车时，在规划或地图外发前停止并保留原方案', async () => {
  const { trip: previous, dates } = sixDayHotelSwitch();
  previous.bookedIds = []; // A real payment protects the order without a manually checked flag.
  const draft = { ...previous.draft, endDate: dates[3], fixedCommitments: [] };
  const change = confirmedReplan(draft);
  const run = newPlanningRun(draft, 'confirmed-outside-order', previous, change.request, { tripId: previous.id, specVersion: 3 });
  run.confirmedBase = { planRevision: 8, specVersion: 2 };
  run.adjustment = change;
  const before = structuredClone(previous), session = new ApiSession('adjustment', '改期保护验收');
  vi.mocked(generateTrip).mockClear();
  vi.mocked(prepareTripMap).mockClear();
  const snapshots: PlanningRun[] = [];
  await expect(executePlanningTask({ runtime: { run, save: async snapshot => { snapshots.push(snapshot); } }, requirements: draft,
    settings: { model: 'deepseek-flash', hasKey: true, hasAmapKey: true, searchEnabled: true }, signal: new AbortController().signal,
    progress: () => {}, session, base: previous.updatedAt })).rejects.toThrow(/K372.*安排在新的旅行日期之外/);
  expect(generateTrip).not.toHaveBeenCalled();
  expect(prepareTripMap).not.toHaveBeenCalled();
  expect(session.snapshot().calls).toEqual([]);
  expect(snapshots.at(-1)?.steps?.verify).toMatchObject({ status: 'blocked', attempts: 0 });
  expect(snapshots.at(-1)?.submission).toBeUndefined();
  expect(previous).toEqual(before);
});

it('保留已订住宿的退房日期和夜数，即使改动的方案没有住宿活动引用', () => {
  const { trip: previous, dates, second } = sixDayTrip();
  previous.bookedIds = [second.id];
  for (const day of previous.plan.days) day.items = day.items.filter(item => item.bookingId !== second.id);
  expect(protectedScheduleConflicts(previous, { ...previous.draft, endDate: dates[3] })).toEqual([
    `「${second.title}」的 ${dates[4]} 安排在新的旅行日期之外`,
  ]);
  const next = structuredClone(previous);
  next.plan.stay.segments![1].checkIn = dates[3];
  next.plan.stay.segments![1].checkOut = dates[5];
  expect(adjustmentCommitIssues(previous, next)).toContain(`已预订酒店的入住、退房或房型日期被改写：${second.title}`);
});
