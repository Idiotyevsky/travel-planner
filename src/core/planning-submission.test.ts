import { expect, it } from 'vitest';
import { demoTrip } from './demo';
import { checkpointRun, newPlanningRun, planningRunSchema, type PlanningRun } from './planning-run';
import { commitPlanningSubmission, planningBase, stagePlanningSubmission } from './planning-submission';

it('首次保存与调整保留各自基线，拒绝覆盖随后编辑', () => {
  const before = demoTrip();
  const candidate = { ...before, updatedAt: new Date(Date.parse(before.updatedAt) + 1000).toISOString() };
  const initial = newPlanningRun(before.draft, 'initial');
  initial.result = candidate;
  expect(planningBase(initial)).toBeNull();
  expect(planningBase(initial, candidate)).toBe(candidate.updatedAt);
  const change = newPlanningRun(before.draft, 'change', before);
  change.result = candidate;
  expect(planningBase(change, before)).toBe(before.updatedAt);
  expect(() => planningBase(change, { ...before, updatedAt: new Date(Date.parse(before.updatedAt) + 2000).toISOString() })).toThrow('已有修改');
  change.savedResultUpdatedAt = candidate.updatedAt;
  expect(planningBase(change, candidate)).toBe(candidate.updatedAt);
  expect(() => planningBase(change, before)).toThrow('已有修改');
});

it('待保存结果在检查点重读后仍能重放同一命令和相同载荷', () => {
  const before = demoTrip();
  const run = newPlanningRun(before.draft, 'plan', before);
  stagePlanningSubmission(run, { ...before, plan: { ...before.plan, title: '待保存结果' } }, before.updatedAt);
  const restored = planningRunSchema.parse(JSON.parse(JSON.stringify(run)));
  expect(restored.submission).toEqual(run.submission);
  expect(restored.submission?.baseUpdatedAt).toBe(before.updatedAt);
  expect(restored.result?.updatedAt.localeCompare(before.updatedAt)).toBe(1);
  expect(JSON.stringify(restored.result)).toBe(JSON.stringify(run.result));
});

it('正式写入回执丢失后重开任务，完整重放命令、行程和检查点版本', async () => {
  const trip = demoTrip();
  const run = newPlanningRun(trip.draft, 'lost-receipt', trip);
  let persisted: PlanningRun | undefined;
  const save = async (snapshot: PlanningRun) => { persisted = structuredClone(snapshot); };
  const runtime = { run, save };
  stagePlanningSubmission(run, trip, trip.updatedAt);
  await checkpointRun(runtime);
  const writes: unknown[] = [];
  const write: Parameters<typeof commitPlanningSubmission>[1] = async (...request) => {
    writes.push(structuredClone(request));
    if (writes.length === 1) throw new TypeError('已提交但连接关闭');
    return request[0];
  };
  await expect(commitPlanningSubmission(runtime, write)).rejects.toThrow('连接关闭');
  expect(persisted?.steps?.commit).toMatchObject({ status: 'running', attempts: 1 });
  await expect(commitPlanningSubmission({ run: persisted!, save }, write)).resolves.toMatchObject({ finalized: true });
  expect(writes[1]).toEqual(writes[0]);
  expect(persisted?.steps?.commit).toMatchObject({ status: 'passed', attempts: 1 });
});
