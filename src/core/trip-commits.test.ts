import { expect, it } from 'vitest';
import { demoTrip } from './demo';
import { TripCommits, setPackedItem } from './trip-commits';

it('保存尚未返回时连续勾选两个预订与两件行李，四个选择都保留', async () => {
  let current = demoTrip(); current.bookedIds = []; current.packedItems = [];
  const baseline = structuredClone(current), writes: string[] = [];
  const store = new TripCommits(() => current, async trip => { writes.push(JSON.stringify(trip)); return trip; }, trip => { current = trip; });
  const changes = baseline.plan.bookings.slice(0, 2).map(booking => store.update(baseline, trip => ({ ...trip, bookedIds: [...trip.bookedIds, booking.id] })));
  changes.push(...baseline.plan.packing.slice(0, 2).map(item => store.update(baseline, trip => setPackedItem(trip, item, true))));
  await Promise.all(changes);
  expect(current.bookedIds).toEqual(baseline.plan.bookings.slice(0, 2).map(booking => booking.id));
  expect(current.packedItems).toEqual(baseline.plan.packing.slice(0, 2)); expect(writes).toHaveLength(4);
});

it('较早准备的完整保存结果不会覆盖排队期间的新修改', async () => {
  let current = demoTrip(); const baseline = current;
  const store = new TripCommits(() => current, async trip => trip, trip => { current = trip; });
  const edit = store.update(baseline, trip => ({ ...trip, bookedIds: [trip.plan.bookings[0].id] }));
  const old = store.save({ ...baseline, plan: { ...baseline.plan, title: '过时结果' } });
  await edit; await expect(old).rejects.toThrow('未覆盖'); expect(current.bookedIds).toHaveLength(1); expect(current.plan.title).toBe(baseline.plan.title);
  await expect(store.save({ ...baseline, plan: { ...baseline.plan, title: '模型迟到的结果' } }, baseline.updatedAt)).rejects.toThrow('未覆盖');
});

it('一次写入失败不会阻塞后续编辑，也不把失败状态当成已保存', async () => {
  let current = demoTrip(), calls = 0; const title = current.plan.title;
  const store = new TripCommits(() => current, async trip => { if (++calls === 1) throw new Error('磁盘写入失败'); return trip; }, trip => { current = trip; });
  await expect(store.update(current, trip => ({ ...trip, plan: { ...trip.plan, title: '失败修改' } }))).rejects.toThrow('磁盘');
  expect(current.plan.title).toBe(title);
  await store.update(current, trip => ({ ...trip, packedItems: [trip.plan.packing[0]] })); expect(current.packedItems).toHaveLength(1);
});

it('删除与保存按顺序执行，迟到的后台写入不能复活已删除的行程', async () => {
  let current: ReturnType<typeof demoTrip> | undefined = demoTrip(); const before = current;
  const store = new TripCommits(() => current, async trip => trip, trip => { current = trip; });
  await store.delete(before.id, async () => {}, () => { current = undefined; });
  await expect(store.save(before)).rejects.toThrow('已删除');
  await expect(store.update(before, trip => trip)).rejects.toThrow('已删除'); expect(current).toBeUndefined();
});

it('快速勾选再取消使用最终意图，存储和界面均保留已提交回执', async () => {
  let current = demoTrip();
  const baseline = current, item = baseline.plan.packing[0];
  let persisted = current;
  const store = new TripCommits(() => current, async (next, base) => {
    expect(base).toBe(persisted.updatedAt);
    persisted = structuredClone(next);
    return persisted;
  }, next => { current = next; });
  await Promise.all([
    store.update(baseline, next => setPackedItem(next, item, true)),
    store.update(baseline, next => setPackedItem(next, item, false)),
  ]);
  expect(current).toBe(persisted);
  expect(current.packedItems).not.toContain(item);
});

it('重放持久命令保留原始载荷及基线，前端采用后端最新回执', async () => {
  const proposed = demoTrip();
  const latest = { ...proposed, updatedAt: new Date(Date.parse(proposed.updatedAt) + 1000).toISOString(), packedItems: [proposed.plan.packing[0]] };
  let current: ReturnType<typeof demoTrip> = structuredClone(latest);
  const store = new TripCommits(() => current, async (next, base, command) => {
    expect(next).toBe(proposed);
    expect(base).toBeNull();
    expect(command).toBe('first-commit');
    return latest;
  }, trip => { current = trip; });
  await expect(store.save(proposed, null, 'first-commit')).resolves.toBe(latest);
  expect(current).toBe(latest);
});
