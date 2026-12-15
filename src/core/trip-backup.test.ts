import { expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { parseSavedTrip } from './storage';
import { decodeTripBackup, encodeCompatibleTripBackup, encodeTripBackup } from './trip-backup';
import { utf8Length } from './trip-size';
import { bookingOptionSchema, budgetKnownAmount } from './types';
import type { SavedTrip } from './types';
import { TripBackupImports } from './trip-backup-import';

it('大于旧版 10 MB 的中文行程可导出、校验及重新读入', async () => {
  const trip = demoTrip();
  const content = '中文'.repeat(20_000);
  trip.sources = Array.from({ length: 88 }, (_, index) => ({
    id: `large-${index}`, url: `https://example.org/saved/${index}`, title: `资料 ${index}`, excerpt: '',
    queriedAt: trip.updatedAt, kind: 'web', state: 'read', content,
  }));
  const backup = await encodeTripBackup(trip);
  expect(utf8Length(backup)).toBeGreaterThan(10_000_000);
  const restored = await decodeTripBackup(backup);
  expect(restored.id).toBe(trip.id);
  expect(restored.sources).toEqual(trip.sources);
  expect(parseSavedTrip(JSON.parse(backup)).id).toBe(trip.id);
  await expect(encodeCompatibleTripBackup(trip)).rejects.toThrow('10 MB');
});

it('exports an independent format-2 copy with protected fees and unsupported information made explicit', async () => {
  const trip = demoTrip();
  trip.schemaVersion = 6;
  trip.draft.mobility = { maxWalkingMeters: 400, stepFree: true };
  const [transport, ticket] = [trip.plan.bookings.find(booking => booking.category === 'transport')!, trip.plan.bookings.find(booking => booking.category === 'ticket')!];
  const day = trip.plan.days[0], [coach] = day.items;
  const sourceId = 'fares', url = 'https://example.org/coach', ruleQuote = '成人票请凭有效证件验票。';
  const row = `${day.date} 公路客运 运营方：验收客运公司 班次 CK-101 上海测试客运站 09:15 → 杭州测试客运中心 10:45 成人票 ¥100`;
  trip.sources.push({ id: sourceId, title: '验收客运公司', url, excerpt: '', queriedAt: trip.updatedAt, kind: 'web', state: 'read', content: `${row}\n${ruleQuote}` });
  transport.url = url;
  transport.sourceIds = [sourceId];
  transport.options = [bookingOptionSchema.parse({ name: 'CK-101 成人票', price: 100, priceType: 'page', priceBasis: 'person', selected: true, url, sourceIds: [sourceId],
    transportService: { mode: 'coach', operator: '验收客运公司', serviceId: 'CK-101', fareClass: '成人票', sourceId, quote: row,
      departure: { date: day.date, time: '09:15', station: '上海测试客运站' }, arrival: { date: day.date, time: '10:45', station: '杭州测试客运中心' } },
    extras: [{ label: '车内饮水', unitPrice: 10, quantity: 1, inclusion: 'included' }, { label: '座位保险', unitPrice: 15, quantity: 1, inclusion: 'optional', selected: false }],
  })];
  transport.ruleObservations = [{ bookingId: transport.id, sourceId, optionIndex: 0, checkedAt: trip.updatedAt, quote: ruleQuote, kind: 'conditions', binding: 'legacy product binding' }];
  Object.assign(coach, { title: 'CK-101 客运', transportMode: 'coach', bookingId: transport.id, optionIndex: 0, cost: 200, sourceIds: [sourceId] });
  trip.bookedIds = [transport.id];
  trip.packedItems = [trip.plan.packing[0]];
  trip.bookingPayments = [{ key: 'coach-payment', bookingId: transport.id, title: transport.title, amountMinor: 20000, recordedAt: trip.updatedAt, category: 'transport', creditBaseMinor: 20000, entries: [
    { id: 'refund', kind: 'refund', amountMinor: 3000, basis: '平台退票凭证', recordedAt: trip.updatedAt },
    { id: 'credit', kind: 'credit', amountMinor: 1500, basis: '服务费减免', recordedAt: trip.updatedAt },
  ] }];
  ticket.options = [bookingOptionSchema.parse({ name: '成人票', price: 80, priceType: 'page', priceBasis: 'person', priceIssue: 'quote_conflict', selected: true })];
  trip.plan.budget = [{ category: '往返大交通', amount: 200, note: '车票', items: [{ label: 'CK-101 成人票', unitPrice: 100, quantity: 2 }] },
    { category: '门票', amount: 160, note: '旧分类小计' }, { category: '餐饮', amount: 35, note: '已知餐费' }];
  trip.research = Array.from({ length: 101 }, (_, index) => ({ id: String(index), title: '读页', detail: '', tool: 'read_page', status: 'success', startedAt: trip.updatedAt, initiatedBy: 'system' }));
  const original = structuredClone(trip);
  const copy = await decodeTripBackup(await encodeCompatibleTripBackup(trip));
  expect(copy.id).not.toBe(trip.id);
  expect(copy.schemaVersion).toBe(2);
  expect(copy.bookedIds).toEqual([transport.id]);
  expect(copy.packedItems).toEqual(trip.packedItems);
  expect(copy.sources).toEqual(trip.sources);
  expect(copy.bookingPayments).toBeUndefined();
  const notes = copy.checks.map(check => check.message).join('\n');
  expect(notes).toContain('原行动要求：每段接驳步行最多 400 米');
  expect(notes).toContain('原行动要求：需要无台阶通行');
  expect(notes).toContain('净实付 ¥170.00');
  expect(notes).toContain('到账退款 ¥30.00');
  expect(notes).toContain('费用冲减 ¥15.00');
  expect(notes).toContain('最近 100 条');
  expect(copy.research).toHaveLength(100);
  const copyCoach = copy.plan.bookings.find(booking => booking.id === transport.id)!;
  expect(copyCoach.options[0]).toMatchObject({ price: 100, extras: [] });
  expect(copyCoach.options[0].detail).toContain('杭州测试客运中心');
  expect(copyCoach.options[0].transportService).toBeUndefined();
  expect(copyCoach.ruleObservations).toBeUndefined();
  expect(copy.plan.days[0].items[0]).toMatchObject({ cost: 200, title: coach.title });
  expect(copy.plan.bookings.find(booking => booking.id === ticket.id)?.options[0]).toMatchObject({ price: null });
  expect(copy.plan.budget.map(budgetKnownAmount)).toEqual([200, 0, 35]);
  expect(trip).toEqual(original);
});

it('校验内容变动，并继续接受没有清单的旧版 JSON', async () => {
  const trip = demoTrip();
  const backup = await encodeTripBackup(trip);
  expect((await decodeTripBackup(JSON.stringify(trip))).id).toBe(trip.id);
  const tampered = JSON.parse(backup);
  tampered.plan.title += '改变';
  await expect(decodeTripBackup(JSON.stringify(tampered))).rejects.toThrow('校验失败');
  tampered.shituBackup.version = 99;
  await expect(decodeTripBackup(JSON.stringify(tampered))).rejects.toThrow('版本不受支持');
});

it('导入保存回执丢失后可重开并找到同一副本，确认后允许再次明确导入', async () => {
  const original = demoTrip();
  const contents = await encodeTripBackup(original);
  const pending = new Map<string, string>();
  const storage = () => ({
    getItem: (key: string) => pending.get(key) ?? null,
    setItem: (key: string, value: string) => { pending.set(key, value); },
    removeItem: (key: string) => { pending.delete(key); },
  });
  const saved = new Map<string, SavedTrip>([[original.id, original]]);
  const read = async (id: string) => saved.get(id);
  const write = vi.fn(async (trip: SavedTrip, _expected?: string | null, _commandId?: string) => {
    saved.set(trip.id, trip);
    throw new TypeError('回执丢失');
  });
  await expect(new TripBackupImports(storage).import(contents, write, read)).rejects.toThrow('重新选择同一文件');
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.calls[0]).toEqual(write.mock.calls[1]);
  expect(pending.size).toBe(1);
  const [firstCopy] = write.mock.calls[0];
  const reopened = await new TripBackupImports(storage).import(contents, write, read);
  expect(reopened).toEqual(firstCopy);
  expect(write).toHaveBeenCalledTimes(2);
  expect(pending.size).toBe(0);
  expect(saved.get(original.id)).toBe(original);

  const additional = await new TripBackupImports(storage).import(contents, async trip => trip, read);
  expect(additional.id).not.toBe(firstCopy.id);
  expect(additional.id).not.toBe(original.id);
});
