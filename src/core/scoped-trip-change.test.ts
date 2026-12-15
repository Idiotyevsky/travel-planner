import { expect, it } from 'vitest';
import { demoTrip } from './demo';
import { applyScopedHotelAdoption } from './hotel-adoption';
import { savedTripSchema } from './storage';
import { applyScopedTripDocument, prepareScopedTripChange, type ScopedTripChange } from './scoped-trip-change';
import { TripCommits, setPackedItem, withWriteVersion } from './trip-commits';
import { directionSchema, hotelStayPriceSchema, tripSchemaVersion } from './types';
import { bookingPaymentKey, editBookingLedger, setBookingPayment, type BookingLedgerEdit } from './booking-payments';
import { bookingRows } from './booking-workbench';

const geo = { kind: 'geography' } as const;

it('adds a map record without rewriting the itinerary or the stored evidence', () => {
  const trip = { ...demoTrip(), schemaVersion: tripSchemaVersion };
  const legacy = { ...trip, locallyImportedNote: '原始档案扩展字段' };
  const key = 'test-direction';
  const route = directionSchema.parse({ status: 'ready', mode: 'walking', queriedAt: trip.updatedAt, distance: 200, duration: 120, message: '', parts: [{ kind: 'walking', name: '', path: [[120, 30], [120.1, 30.1]] }] });
  const command = prepareScopedTripChange(trip, { ...trip, directions: { [key]: route } }, geo, 'geography');
  expect(command.edits).toEqual([{ path: ['directions', key], value: route }]);
  expect(applyScopedTripDocument(legacy, command)).toEqual({ ...legacy, directions: { [key]: route } });
  expect(() => applyScopedTripDocument(legacy, { ...command, edits: [{ path: ['plan', 'title'], value: '不同标题' }] })).toThrow('允许范围');
});

it('persists the selected room and its budget while preserving unrelated paid and booked options', () => {
  const trip = savedTripSchema.parse(demoTrip());
  const intent = { bookingId: 'demo-hotel-value', optionIndex: 0 };
  const latest = setPackedItem({ ...trip, bookedIds: ['demo-train'] }, trip.plan.packing[0], true);
  const next = applyScopedHotelAdoption(trip, latest, intent);
  const command = prepareScopedTripChange(latest, next, { kind: 'hotel', ...intent }, 'room');
  const saved = savedTripSchema.parse(applyScopedTripDocument(latest, command));
  expect(saved.plan.bookings.find(booking => booking.id === intent.bookingId)?.options[0].selected).toBe(true);
  expect(saved.plan.budget.find(row => row.category === '住宿')?.amount).toBe(640);
  expect(saved.plan.bookings.find(booking => booking.id === 'demo-train')).toEqual(latest.plan.bookings[0]);
  expect(saved.bookedIds).toEqual(['demo-train']);
  expect(saved.packedItems).toEqual([trip.plan.packing[0]]);
  expect(command.edits.map(edit => edit.path[0])).not.toContain('bookedIds');
  expect(() => applyScopedTripDocument({ ...latest, bookedIds: ['demo-hotel'] }, command)).toThrow('允许范围');
});

it('rebases after a competing write and replays a lost receipt under the same command ID', async () => {
  let current = demoTrip();
  const baseline = current, item = baseline.plan.packing[0];
  let host = withWriteVersion(setPackedItem(baseline, item, true), baseline.updatedAt);
  const commands: ScopedTripChange[] = [];
  const store = new TripCommits(() => current, async trip => trip, trip => { current = trip; });
  const result = await store.updateScoped(current.id, geo, latest => ({ ...latest, routeNeedsReview: true }), async command => {
    commands.push(structuredClone(command));
    if (commands.length === 1) throw Object.assign(new Error('当前行程已更新'), { code: 'trip_scope_stale' });
    if (commands.length === 2) {
      const updated = applyScopedTripDocument(host, command) as typeof host;
      host = withWriteVersion(updated, host.updatedAt);
      throw new TypeError('提交后的连接中断');
    }
    return host;
  }, async () => host);
  expect(commands.map(command => command.baseUpdatedAt)[0]).toBe(baseline.updatedAt);
  expect(commands[0].commandId).not.toBe(commands[1].commandId);
  expect(commands[1]).toEqual(commands[2]);
  expect(commands[1].edits).toEqual([{ path: ['routeNeedsReview'], value: true }]);
  expect(result.routeNeedsReview).toBe(true);
  expect(current.packedItems).toEqual([item]);
});

it('rebases a refund after another window records a different order and keeps the command after both replies are lost', async () => {
  const baseline = { ...demoTrip(), schemaVersion: tripSchemaVersion };
  const rows = bookingRows(baseline);
  const key = bookingPaymentKey(rows.find(row => row.category === 'transport')!, baseline.draft)!;
  const secondKey = bookingPaymentKey(rows.find(row => row.category === 'hotel')!, baseline.draft)!;
  let client = withWriteVersion(setBookingPayment(baseline, key, 10000, null), baseline.updatedAt);
  const untouched = setPackedItem(setBookingPayment(client, secondKey, 21000, null), client.plan.packing[0], true);
  let host = withWriteVersion(untouched, client.updatedAt);
  const scope = { kind: 'ledger', key } as const;
  const edit = { action: 'record', kind: 'refund', id: 'one-refund', amountMinor: 2222, basis: '到账凭证', expectedForecastMinor: null } as const;
  const seen: ScopedTripChange[] = [];
  const instance = new TripCommits(() => client, async trip => trip, trip => { client = trip; });
  const write = async (command: ScopedTripChange) => {
    seen.push(structuredClone(command));
    if (seen.length === 1) throw Object.assign(new Error('版本已变化'), { code: 'trip_scope_stale' });
    if (seen.length === 2) host = withWriteVersion(applyScopedTripDocument(host, command) as typeof client, host.updatedAt);
    if (seen.length <= 3) throw new TypeError('已写入，回执中断');
    return host;
  };
  const submit = () => instance.updateScoped(client.id, scope, latest => editBookingLedger(latest, key, edit), write, async () => host, JSON.stringify(edit));
  await expect(submit()).rejects.toThrow('保存结果暂未确认');
  host = withWriteVersion(setBookingPayment(host, secondKey, 25000, 21000), host.updatedAt);
  await expect(submit()).resolves.toBe(host);
  expect(seen[1].commandId).not.toBe(seen[0].commandId);
  expect(seen[2]).toEqual(seen[1]);
  expect(seen[3]).toEqual(seen[1]);
  expect(client.bookingPayments?.find(record => record.key === key)?.entries).toEqual([expect.objectContaining({ id: edit.id, amountMinor: 2222 })]);
  expect(client.bookingPayments?.find(record => record.key === secondKey)?.amountMinor).toBe(25000);
  expect(client.packedItems).toEqual(untouched.packedItems);
  expect(client.plan).toEqual(baseline.plan);
});

it('refuses a stale correction to the same payment while keeping an unrelated raw field', async () => {
  const trip = demoTrip(), key = bookingPaymentKey(bookingRows(trip)[0], trip.draft)!;
  let current = withWriteVersion(setBookingPayment(trip, key, 5000, null), trip.updatedAt);
  const raw = { ...current, importedField: '旧档原字段' };
  const host = withWriteVersion(setBookingPayment(raw, key, 6000, 5000), current.updatedAt);
  const edit: BookingLedgerEdit = { action: 'payment', amountMinor: 5500, expectedAmountMinor: 5000 };
  const scope = { kind: 'ledger', key } as const;
  const instance = new TripCommits(() => current, async trip => trip, trip => { current = trip; });
  let attempts = 0;
  await expect(instance.updateScoped(trip.id, scope, latest => editBookingLedger(latest, key, edit), async () => {
    attempts++;
    throw Object.assign(new Error('版本已变化'), { code: 'trip_scope_stale' });
  }, async () => host)).rejects.toThrow('付款记录已更新');
  expect(attempts).toBe(1);
  expect(current).toMatchObject({ bookingPayments: [{ amountMinor: 6000 }], importedField: raw.importedField });
  const change = prepareScopedTripChange(host, setBookingPayment(host, key, 6200, 6000), scope, 'single-ledger');
  expect(() => applyScopedTripDocument(host, { ...change, edits: [...change.edits, { path: ['plan', 'title'], value: '越界' }] })).toThrow('允许范围');
  expect(applyScopedTripDocument(host, change)).toMatchObject({ bookingPayments: [{ amountMinor: 6200 }], importedField: raw.importedField });
});

it('sends one dated rate and retains raw rates for other stays', () => {
  const trip = demoTrip();
  const [first, second, third] = trip.plan.days.map(day => day.date);
  const room = trip.plan.bookings[1];
  room.city = '杭州';
  trip.plan.stay.segments = [
    { city: '杭州', checkIn: first, checkOut: second, bookingId: room.id, optionIndex: 0 },
    { city: '杭州', checkIn: second, checkOut: third, bookingId: room.id, optionIndex: 0 },
  ];
  const rate = (checkIn: string, checkOut: string, price: number) => hotelStayPriceSchema.parse({ ...room.options[0], checkIn, checkOut, adults: 2, rooms: 1, price });
  room.options[0].stayPrices = [rate(first, second, 420), rate(second, third, 450)];
  const next = structuredClone(trip);
  next.plan.bookings[1].options[0].stayPrices![0] = rate(first, second, 390);
  next.localChange = { id: 'dated', kind: 'hotel_selection', bookingId: room.id, optionIndex: 0, baseUpdatedAt: trip.updatedAt, committedAt: trip.updatedAt, affectedDays: [first], checks: [], pending: [] };
  const scope = { kind: 'hotel', bookingId: room.id, optionIndex: 0, segmentKey: `${first}:${second}:杭州` } as const;
  const command = prepareScopedTripChange(trip, next, scope, 'one-stay');
  const patch = command.edits.find(edit => edit.path.at(-1) === 'stayPrices')!;
  expect(patch).toEqual({ path: ['plan', 'bookings', 1, 'options', 0, 'stayPrices'], value: [rate(first, second, 390)] });
  const raw = structuredClone(trip);
  Object.assign(raw.plan.bookings[1].options[0].stayPrices![1], { legacyQuoteDetails: '保留非目标原文' });
  const saved = applyScopedTripDocument(raw, command) as typeof trip;
  expect(saved.plan.bookings[1].options[0].stayPrices).toEqual([raw.plan.bookings[1].options[0].stayPrices![1], rate(first, second, 390)]);
  expect(() => applyScopedTripDocument(raw, { ...command, edits: [{ path: patch.path, value: [rate(second, third, 1)] }] })).toThrow('允许范围');
});

it('persists synthesized routeGuides under geography scope even when routeGuides was absent or null', () => {
  const trip = { ...demoTrip(), schemaVersion: tripSchemaVersion };
  const date = trip.plan.days[0].date;
  const guide = {
    date,
    headline: '清晨西街漫步，午后开元寺寻幽',
    paceSummary: '步行衔接顺畅，整体舒缓',
    generatedAt: trip.updatedAt,
    source: 'agent' as const,
    stops: [{ order: 1, label: '西街', tag: '早市' }],
    legs: [{ from: '西街', to: '开元寺', mode: 'walking' as const, summary: '步行约6分钟可达', steps: [] }],
  };
  const command = prepareScopedTripChange(trip, { ...trip, routeGuides: { [date]: guide } }, geo, 'route-guide');
  expect(command.edits).toEqual([{ path: ['routeGuides', date], value: guide }]);
  expect(applyScopedTripDocument({ ...trip, routeGuides: null }, command)).toMatchObject({
    routeGuides: { [date]: guide },
  });
});
