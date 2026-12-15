import { describe, expect, it } from 'vitest';
import { demoTrip } from './demo';
import { datePlanningFingerprint, dateStepId, eligiblePlanningReuse, planningFingerprint, planningStepsSchema, reusableConfirmedDates, reusableDates, reusableOverview, reusableResearchSources, reusedDateEvidenceCurrent, setPlanningStep } from './planning-steps';
import { newPlanningRun, planningRunSchema } from './planning-run';
import { planningRunSummary } from './planning-run-summary';
import { bookingOptionSchema } from './types';
import { confirmedReplan } from './trip-project';

describe('可恢复规划步骤', () => {
  it('以相同对象语义生成稳定指纹，保留有顺序意义的数组', () => {
    expect(planningFingerprint({ title: '示例', values: [{ a: 1, b: 2 }] })).toBe(planningFingerprint({ values: [{ b: 2, a: 1 }], title: '示例' }));
    expect(planningFingerprint(['杭州', '绍兴'])).not.toBe(planningFingerprint(['绍兴', '杭州']));
  });

  it('指纹绑定住宿生效日期、退房、固定活动和明确日期的班次', () => {
    const { draft, plan } = demoTrip();
    const [first, second, third] = plan.days.map(day => day.date);
    const accommodation = plan.bookings.find(booking => booking.category === 'hotel')!;
    plan.stay.segments = [{ checkIn: first, checkOut: second, city: '杭州', bookingId: accommodation.id, optionIndex: 0 }];
    const rail = plan.bookings.find(booking => booking.category === 'transport')!;
    rail.options = [bookingOptionSchema.parse({
      name: 'G131 二等座', selected: true, transportService: {
        mode: 'rail', serviceId: 'G131', fareClass: '二等座', departure: { date: third, time: '09:00', station: '杭州东站' },
        arrival: { date: third, time: '10:00', station: '上海虹桥站' }, sourceId: 'S1', quote: '用于测试定位日期和票种的原文记录',
      },
    })];
    const keys = (value = plan, confirmed = draft) => plan.days.map(day => datePlanningFingerprint(confirmed, value, day.date));
    const original = keys();

    const text = structuredClone(plan);
    text.title += '新标题';
    text.summary += '补充背景信息';
    text.bookings.find(booking => booking.id === accommodation.id)!.options.push(bookingOptionSchema.parse({ name: '后备房型' }));
    expect(keys(text)).toEqual(original);

    const room = structuredClone(plan);
    room.bookings.find(booking => booking.id === accommodation.id)!.options[0].price = 666;
    const roomKeys = keys(room);
    expect(roomKeys.map((key, index) => key === original[index])).toEqual([false, false, true]);

    const train = structuredClone(plan);
    train.bookings.find(booking => booking.id === rail.id)!.options[0].transportService!.departure.time = '09:10';
    expect(keys(train).map((key, index) => key === original[index])).toEqual([true, true, false]);

    const event = { ...draft, fixedCommitments: [{ id: 'first-day', kind: 'no_sightseeing' as const, date: first }] };
    expect(keys(plan, event).map((key, index) => key === original[index])).toEqual([false, true, true]);
  });

  it('重复尝试后的输出依据随检查点往返，旧检查点可继续打开', () => {
    const run = newPlanningRun(demoTrip().draft, 'step-checkpoint');
    expect(planningRunSchema.parse(run).steps).toBeUndefined();
    const id = dateStepId(run.draft.startDate);
    const firstInput = planningFingerprint('第一个总览');
    const outputId = planningFingerprint('已检查的日期安排');
    setPlanningStep(run, id, { status: 'running', inputFingerprint: firstInput });
    setPlanningStep(run, id, { status: 'passed', inputFingerprint: firstInput, outputId });
    const nextInput = planningFingerprint('更新后的日期依赖');
    setPlanningStep(run, id, { status: 'pending', inputFingerprint: nextInput });
    setPlanningStep(run, id, { status: 'running', inputFingerprint: nextInput });
    setPlanningStep(run, id, { status: 'failed', inputFingerprint: nextInput, reason: '返回无有效日期' });
    expect(planningRunSchema.parse(JSON.parse(JSON.stringify(run))).steps?.[id]).toEqual({
      id, attempts: 2, dependsOn: ['overview'], status: 'failed', inputFingerprint: nextInput,
      reason: '返回无有效日期', priorOutput: { inputFingerprint: firstInput, outputId },
    });
    expect(planningStepsSchema.safeParse({ [id]: { ...run.steps![id], id: 'overview' } }).success).toBe(false);
  });

  it('简表的已生成日期数排除仍待重编的旧安排', () => {
    const trip = demoTrip(), run = newPlanningRun(trip.draft, 'summary-step');
    run.days = structuredClone(trip.plan.days);
    const id = dateStepId(trip.draft.startDate);
    setPlanningStep(run, id, { status: 'pending', inputFingerprint: planningFingerprint('待核对的日期') });
    expect(planningRunSummary(run)?.readyDayCount).toBe(trip.plan.days.length - 1);
    expect(run.days).toEqual(trip.plan.days);
  });

  it('跨版本复用核对步骤产物、原始来源、新需求时窗及报价适用条件', () => {
    const trip = demoTrip(), now = Date.now();
    const tripId = 'unpublished-trip';
    const old = newPlanningRun(trip.draft, 'from-v1', undefined, undefined, { tripId, specVersion: 1 });
    const current = newPlanningRun({ ...trip.draft, startTime: '09:00' }, 'to-v2', undefined, undefined, { tripId, specVersion: 2 });
    current.draft.startTime = old.draft.startTime === '09:00' ? '08:50' : '09:00';
    current.reuseFromRunId = old.id;
    const { days, ...overview } = trip.plan;
    const [first, second, third] = days.map(day => day.date);
    days[1].items[0].sourceIds = ['read'];
    days[0].items[0].sourceIds = ['excluded'];
    trip.sources = ['read', 'excluded'].map(id => ({ id, title: id, url: `https://rail.example.test/${id}`, content: '原始引用的公开证据内容',
      queriedAt: new Date(now).toISOString(), kind: 'web', state: 'read', excerpt: '' }));
    old.days = days;
    old.overview = overview;
    old.overviewStatus = 'ready';
    old.result = trip;
    old.revision = 1;
    const overviewInput = planningFingerprint('完整原总览输入');
    setPlanningStep(old, 'overview', { status: 'passed', inputFingerprint: overviewInput, outputId: planningFingerprint(overview) });
    for (const day of days) setPlanningStep(old, dateStepId(day.date), {
      status: 'passed', inputFingerprint: datePlanningFingerprint(old.draft, overview, day.date, old.specVersion, trip.sources), outputId: planningFingerprint(day),
    });
    const snapshot = structuredClone(old);
    expect(eligiblePlanningReuse(current, old)).toBe(true);
    expect(eligiblePlanningReuse({ ...current, previous: trip }, old)).toBe(false);
    expect(eligiblePlanningReuse(current, { ...old, savedResultUpdatedAt: trip.updatedAt })).toBe(false);
    expect(eligiblePlanningReuse({ ...current, tripId: 'another-project' }, old)).toBe(false);
    expect(reusableOverview(old, overviewInput, trip.sources, now)?.reusedFrom).toMatchObject({ runId: old.id, specVersion: 1 });
    expect(reusableOverview(old, planningFingerprint('不同总览输入'), trip.sources, now)).toBeUndefined();

    const reusedSources = reusableResearchSources(old, current.draft, now);
    expect(reusedSources.map(source => source.id)).toEqual(['read']);
    const daysFor = (sources = reusedSources, value = overview, at = now, archived = old) =>
      reusableDates(archived, current.draft, value, [first, second, third], sources, at).map(result => result.day.date);
    expect(daysFor()).toEqual([second, third]);
    expect(daysFor([{ ...reusedSources[0], content: '同一 ID 下的不相同正文' }])).toEqual([third]);
    expect(daysFor(reusedSources, overview, now + 2 * 3600000)).toEqual([third]);
    expect(reusedDateEvidenceCurrent(days[1], current.draft, overview, reusedSources, now)).toBe(true);
    expect(reusedDateEvidenceCurrent(days[1], current.draft, overview, reusedSources, now + 2 * 3600000)).toBe(false);
    const changed = structuredClone(overview);
    changed.bookings.find(booking => booking.category === 'hotel')!.options[0].appliesTo = '新报价适用条件';
    expect(daysFor(reusedSources, changed)).toEqual([]);
    const editedArtifact = structuredClone(old);
    editedArtifact.days![1].theme += '未经验证的改动';
    editedArtifact.result!.plan.days[1].theme += '未经验证的改动';
    expect(daysFor(reusedSources, overview, now, editedArtifact)).toEqual([third]);
    const failedProduct = structuredClone(old);
    failedProduct.result!.sources[0].state = 'blocked';
    expect(daysFor(reusedSources, overview, now, failedProduct)).toEqual([third]);
    expect(old).toEqual(snapshot);
  });

  it('定稿日期只复用与正式基线及原始资料一致的安排', () => {
    const previous = demoTrip(), now = Date.now(), dates = previous.plan.days.map(day => day.date);
    const [first, second, third] = dates;
    previous.sources = [{ id: 'S17', kind: 'web', state: 'read', url: 'https://example.org/visit', title: '游览说明',
      excerpt: '', content: '按指定位置核对的安排和原文。', queriedAt: new Date(now).toISOString() }];
    previous.plan.days[1].items[0].sourceIds = ['S17'];
    const draft = { ...previous.draft, startTime: '09:15' }, adjustment = confirmedReplan(draft);
    const run = newPlanningRun(draft, 'revised-published', previous, adjustment.request, { tripId: previous.id, specVersion: 3 });
    run.confirmedBase = { planRevision: 4, specVersion: 1 };
    run.adjustment = adjustment;
    const reuse = (input = run, sources = previous.sources, at = now) => reusableConfirmedDates(input, input.draft, previous.plan, dates, sources, at).map(({ day }) => day.date);
    expect(reuse()).toEqual([second, third]);
    expect(reuse(run, [{ ...previous.sources[0], content: '同一引用下发生原文变化' }])).toEqual([third]);
    expect(reuse(run, previous.sources, now + 2 * 3600000)).toEqual([third]);
    expect(reuse({ ...run, confirmedBase: undefined })).toEqual([]);
    expect(reuse({ ...run, tripId: 'other-trip' })).toEqual([]);
    const noSight = { ...draft, fixedCommitments: [{ id: 'busy', kind: 'no_sightseeing' as const, date: third }] };
    expect(reuse({ ...run, draft: noSight, adjustment: confirmedReplan(noSight) })).toEqual([second]);
    const invalid = structuredClone(run);
    invalid.previous!.checks.push({ severity: 'error', scope: `${second}:1`, message: '活动衔接存在冲突。' });
    expect(reuse(invalid)).toEqual([third]);
    const budget = { ...previous.draft, budget: previous.draft.budget + 200 };
    expect(reuse({ ...run, draft: budget, adjustment: confirmedReplan(budget) })).toEqual([]);
    expect(previous.plan.days[0].date).toBe(first);
  });

  it('延长一天只让原末日退出沿用，住宿段或约束真的变化时仍重新核对', () => {
    const previous = demoTrip(), now = Date.now(), dates = previous.plan.days.map(day => day.date);
    const endDate = new Date(Date.parse(`${dates[2]}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const draft = { ...previous.draft, endDate }, adjustment = confirmedReplan(draft);
    const run = newPlanningRun(draft, 'extend-confirmed-dates', previous, adjustment.request, { tripId: previous.id, specVersion: 3 });
    run.confirmedBase = { planRevision: 4, specVersion: 2 };
    run.adjustment = adjustment;
    const reuse = (overview = previous.plan) => reusableConfirmedDates(run, draft, overview, [...dates, endDate], previous.sources, now).map(({ day }) => day.date);
    expect(reuse()).toEqual(dates.slice(0, -1));
    const changedLodging = structuredClone(previous.plan);
    changedLodging.stay.nights = (changedLodging.stay.nights || 2) + 1;
    expect(reuse(changedLodging)).toEqual([]);
    const changedMeeting = structuredClone(previous.plan);
    changedMeeting.fixedEvents = [{ title: '客户会议', date: dates[1], city: '杭州', location: '会展中心', sourceText: '下午参加客户会议', noSightseeing: false }];
    expect(reuse(changedMeeting)).toEqual([dates[0]]);
  });
});
