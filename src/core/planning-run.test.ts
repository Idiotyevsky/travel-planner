import { expect, it } from 'vitest';
import { checkpointRun, CHECKPOINT_CONFLICT, newPlanningRun, type PlanningRun } from './planning-run';
import { emptyDraft } from './types';

function testStore() {
  let stored: PlanningRun | undefined;
  const save = async (run: PlanningRun, expected: number | null) => {
    if (stored?.revision === run.revision && JSON.stringify(stored) === JSON.stringify(run)) return;
    if ((stored?.revision ?? null) !== expected || run.revision !== (expected ?? 0) + 1) throw new Error(CHECKPOINT_CONFLICT);
    stored = structuredClone(run);
  };
  return { save, read: () => structuredClone(stored) };
}

it('queues local checkpoints in invocation order and advances the acknowledged revision', async () => {
  const run = newPlanningRun(emptyDraft(), 'queue');
  let releaseFirst!: () => void;
  const waitForFirst = new Promise<void>(resolve => { releaseFirst = resolve; });
  const writes: Array<{ status: PlanningRun['status']; revision: number; expected: number | null }> = [];
  const context = { run, save: async (snapshot: PlanningRun, expected: number | null) => {
    writes.push({ status: snapshot.status, revision: snapshot.revision, expected });
    if (writes.length === 1) await waitForFirst;
  } };

  const first = checkpointRun(context);
  run.status = 'interrupted';
  const second = checkpointRun(context);
  await Promise.resolve();
  expect(run.revision).toBe(0);
  expect(writes).toEqual([{ status: 'running', revision: 1, expected: null }]);
  releaseFirst();
  await Promise.all([first, second]);
  expect(writes).toEqual([
    { status: 'running', revision: 1, expected: null },
    { status: 'interrupted', revision: 2, expected: 1 },
  ]);
  expect(run.revision).toBe(2);
});

it('a losing editor cannot increment through another window’s checkpoint', async () => {
  const run = newPlanningRun(emptyDraft(), 'stale');
  const store = testStore();
  await checkpointRun({ run, save: store.save });
  const stale = structuredClone(run);
  run.warnings = ['new result'];
  await checkpointRun({ run, save: store.save });

  stale.status = 'interrupted';
  await expect(checkpointRun({ run: stale, save: store.save })).rejects.toThrow(CHECKPOINT_CONFLICT);
  await expect(checkpointRun({ run: stale, save: store.save })).rejects.toThrow(CHECKPOINT_CONFLICT);
  expect(stale.revision).toBe(1);
  expect(store.read()?.warnings).toEqual(['new result']);
});

it('replays the same snapshot after a lost acknowledgement and then saves newer changes', async () => {
  const run = newPlanningRun(emptyDraft(), 'acknowledgement');
  const store = testStore();
  const attempts: PlanningRun[] = [];
  const context = { run, save: async (snapshot: PlanningRun, expected: number | null) => {
    attempts.push(structuredClone(snapshot));
    await store.save(snapshot, expected);
    if (attempts.length === 1) throw new Error('response lost');
  } };
  await expect(checkpointRun(context)).rejects.toThrow('response lost');
  expect(run.revision).toBe(0);
  run.status = 'interrupted';
  await checkpointRun(context);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[2]).toMatchObject({ revision: 2, status: 'interrupted' });
  expect(run.revision).toBe(2);
});

it('can retry a failed write without advancing an unchanged snapshot twice', async () => {
  const run = newPlanningRun(emptyDraft(), 'retry');
  const store = testStore();
  let tries = 0;
  const context = { run, save: async (snapshot: PlanningRun, expected: number | null) => {
    if (++tries === 1) throw new Error('temporary write failure');
    await store.save(snapshot, expected);
  } };
  await expect(checkpointRun(context)).rejects.toThrow('temporary write failure');
  await checkpointRun(context);
  expect(tries).toBe(2);
  expect(run.revision).toBe(1);
  expect(store.read()).toEqual(run);
});
