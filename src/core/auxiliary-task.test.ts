import { expect, it, vi } from 'vitest';
import { executeAuxiliaryTask, newAuxiliaryRun } from './auxiliary-task';
import { demoTrip } from './demo';
import { sightMediaTarget } from './media';
import type { PlanningRun } from './planning-run';
import { applyScopedTripDocument, type ScopedTripChange } from './scoped-trip-change';
import { setPackedItem, withWriteVersion } from './trip-commits';
import type { SavedTrip, Settings, Source } from './types';

const settings: Settings = { model: 'deepseek-flash', hasKey: false, hasAmapKey: false, searchEnabled: false };
const signal = new AbortController().signal;

function mediaFixture() {
  const trip = demoTrip();
  const sight = trip.plan.days[0].items.find(item => item.category === 'sight')!;
  const source: Source = { id: 'gallery', url: 'https://example.org/gallery', title: sight.location, excerpt: '历史依据', kind: 'web', state: 'read', queriedAt: trip.updatedAt, content: '保留网页原文。' };
  trip.sources = [source];
  sight.sourceIds = [source.id];
  const target = sightMediaTarget(sight);
  const page = { url: source.url, title: source.title, content: source.content, images: [{ id: 'cover', url: 'https://example.org/gallery/cover.jpg', caption: source.title, kind: 'photo' }] };
  return { trip, target, page, sight };
}

it('保留已取得的图片回执和待写命令，重启遇到并发修改后复用回复并重新生成局部补丁', async () => {
  const { trip, target, page } = mediaFixture();
  let current = trip;
  let persisted!: PlanningRun;
  let blocked = true;
  const commands: ScopedTripChange[] = [];
  const dispatch = vi.fn(async () => page);
  const save = async (snapshot: PlanningRun) => { persisted = structuredClone(snapshot); };
  const io = { settings, signal, dispatch, readTrip: async () => current, write: async (change: ScopedTripChange, revision: number) => {
    commands.push(structuredClone(change));
    expect(persisted.scopedSubmission).toEqual(change);
    expect(persisted.revision).toBe(revision);
    if (blocked) throw Object.assign(new Error('模拟写盘故障'), { code: 'trip_scope_storage', retryable: true });
    if (current.updatedAt !== change.baseUpdatedAt) throw Object.assign(new Error('另一窗口已编辑'), { code: 'trip_scope_stale' });
    current = withWriteVersion(applyScopedTripDocument(current, change) as SavedTrip, current.updatedAt);
    return current;
  } };
  await expect(executeAuxiliaryTask({ ...io, runtime: { run: newAuxiliaryRun(trip, { kind: 'media', target }), save } })).rejects.toThrow('写盘故障');
  expect(commands[0]).toEqual(commands[1]);
  expect(Object.keys(persisted.auxiliary!.responses)).toHaveLength(1);
  const oldCommand = persisted.scopedSubmission;
  expect(persisted.apiRun?.calls.filter(call => call.status === 'success')).toHaveLength(1);
  current = withWriteVersion(setPackedItem(current, trip.plan.packing[0], true), current.updatedAt);
  blocked = false;
  await expect(executeAuxiliaryTask({ ...io, runtime: { run: structuredClone(persisted), save } })).resolves.toContain('1张参考照片');
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(commands[2]).toEqual(oldCommand);
  expect(commands[3].commandId).not.toBe(oldCommand?.commandId);
  expect(current.plan).toEqual(trip.plan);
  expect(current.packedItems).toEqual([trip.plan.packing[0]]);
  expect(current.sources[0]).toMatchObject({ content: trip.sources[0].content, images: page.images });
  expect(persisted.status).toBe('completed');
  expect(persisted.apiRun?.calls.map(call => call.status)).toEqual(['success', 'cached']);
});

it('关联景点已从当前行程消失时停止补查，外部服务调用和行程写入均为零', async () => {
  const { trip, target, sight } = mediaFixture();
  const current = structuredClone(trip);
  current.plan.days[0].items = current.plan.days[0].items.filter(item => item.title !== sight.title);
  const dispatch = vi.fn(), write = vi.fn();
  await expect(executeAuxiliaryTask({ runtime: { run: newAuxiliaryRun(trip, { kind: 'media', target }), save: async () => {} }, settings, signal,
    readTrip: async () => current, write, dispatch })).rejects.toThrow('资料已变化');
  expect(dispatch).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});
