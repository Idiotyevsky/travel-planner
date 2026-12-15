import { expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { bookingPaymentKey, editBookingLedger, parseBookingPaymentInput, paymentBudgetProjection, setBookingPayment } from './booking-payments';
import { bookingRows } from './booking-workbench';
import { reconcileBookingCosts } from './booking-ledger';
import { applyAdjustmentPatch } from './adjustment';
import { generateTrip } from './agent';
import { prepareTripWrite } from './planning-submission';
import { encodeTripBackup, decodeTripBackup } from './trip-backup';
import { tripMarkdown } from './export';
import { bookingOptionSchema, type SavedTrip } from './types';
import { estimatedTotal } from './validation';
import { parseSavedTrip } from './storage';
import { tripBudgetOverview } from './trip-budget';
import { adjustmentCommitIssues } from './adjustment-transaction';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));

function fixture() {
  const trip = demoTrip(), ticket = trip.plan.bookings.find(booking => booking.category === 'ticket')!;
  ticket.title = '会展中心门票';
  ticket.options = [bookingOptionSchema.parse({
    name: '成人票', selected: true, price: 100, priceType: 'estimate', priceBasis: 'person',
    extras: [
      { label: '服务费', unitPrice: 50, quantity: 1, inclusion: 'required', costId: 'ticket-service-fee' },
      { label: '餐饮', unitPrice: 40, quantity: 2, inclusion: 'included' },
      { label: '可选语音导览', unitPrice: 10, quantity: 2, inclusion: 'optional', selected: true },
      { label: '可选设备', unitPrice: 20, quantity: 1, inclusion: 'optional' },
      { label: '可退押金', unitPrice: 200, quantity: 1, chargeType: 'refundable_deposit' },
      { label: '可选设备押金', unitPrice: 100, quantity: 1, chargeType: 'refundable_deposit', inclusion: 'optional' },
    ],
  })];
  trip.draft.travelers = 2;
  trip.plan.stay = { ...trip.plan.stay, nights: 0, segments: [] };
  trip.plan.bookings = [ticket];
  trip.plan.budget = [{ category: '门票', amount: 0, note: '', items: [] }, { category: '机动费用', amount: 40, note: '' }];
  trip.bookedIds = [ticket.id];
  trip.plan.days.forEach(day => day.items.forEach(item => { if (item.category === 'sight') item.bookingId = ticket.id; }));
  expect(reconcileBookingCosts(trip.plan, trip.sources, trip.draft, trip.bookedIds)).toEqual([]);
  const key = bookingPaymentKey(bookingRows(trip)[0], trip.draft)!;
  return { trip, key };
}

const pay = (trip: SavedTrip, key: string, amount: string, expected: number | null = null) => setBookingPayment(trip, key, parseBookingPaymentInput(amount), expected);

it('protects the paid ticket even before the user marks the booking as confirmed', () => {
  const { trip, key } = fixture();
  trip.bookedIds = [];
  const paid = pay(trip, key, '50');
  const { costId } = paid.plan.bookings[0].options[0];
  const refreshed = structuredClone(paid);
  refreshed.lastAdjustment = { title: '补查门票', operation: 'booking_evidence', status: 'applied', disposition: 'committed',
    requestedAt: refreshed.updatedAt, instruction: '只补查票种规则', changes: [], issues: [],
    beforeTotal: estimatedTotal(paid.plan), afterTotal: estimatedTotal(paid.plan) };
  expect(adjustmentCommitIssues(paid, refreshed)).toEqual([]);
  const removed = { ...refreshed, bookingPayments: [] };
  expect(adjustmentCommitIssues(paid, removed)).toContain('调整不能改写已有付款和冲减账目');
  const changed = structuredClone(refreshed);
  changed.plan.days.flatMap(day => day.items).find(item => item.bookingId === paid.plan.bookings[0].id)!.optionIndex = 1;
  expect(adjustmentCommitIssues(paid, changed)).toContain('已有账目的项目的实际日期、班次或安排被改写：会展中心门票');
  const disguised = structuredClone(refreshed);
  const line = disguised.plan.budget[0].items!.find(item => item.costId === costId)!;
  line.unitPrice -= 20;
  disguised.plan.budget[0].items!.push({ label: '其他项目', unitPrice: 40, quantity: 1 });
  expect(adjustmentCommitIssues(paid, disguised)).toContain('已有账目的原费用明细被改写：会展中心门票');
  const largerGroup = structuredClone(paid);
  largerGroup.draft.travelers++;
  expect(bookingRows(largerGroup)[0]).toMatchObject({ booked: false, amount: 270, choice: '成人票 · 2 人' });
});

it('rejects a date-range change that detaches a paid order without a linked activity', () => {
  const { trip } = fixture();
  for (const day of trip.plan.days) for (const item of day.items) delete item.bookingId;
  const key = bookingPaymentKey(bookingRows(trip)[0], trip.draft)!;
  const paid = pay(trip, key, '50');
  const next = structuredClone(paid);
  next.draft.endDate = '2026-12-31';
  expect(adjustmentCommitIssues(paid, next)).toContain('已有账目与原订购项目的关联会丢失：会展中心门票');
});

it('F05 separates partial payment from its estimate, included charges, optional extras, contingency and deposits', () => {
  const { trip, key } = fixture();
  expect(paymentBudgetProjection(trip)).toMatchObject({ paidMinor: 0, remainingMinor: 27000, unrecordedBooked: 1, contingencyMinor: 4000, estimatedDepositsMinor: 20000 });
  const partial = pay(trip, key, '125.37');
  expect(paymentBudgetProjection(partial)).toMatchObject({ paidMinor: 12537, budgetPaidMinor: 12537, remainingMinor: 14463, projectedKnownMinor: 27000, unrecordedBooked: 0, estimatedDepositsMinor: 20000 });
  expect(estimatedTotal(partial.plan)).toBe(310);
  expect(partial.plan).toBe(trip.plan);
  expect(partial.bookedIds).toEqual(trip.bookedIds);
  expect(tripMarkdown(partial)).toContain('预计待支出：¥144.63');
  expect(tripMarkdown(partial)).toContain('可退押金的预计资金占用：¥200');
});

it('supports correction, rejects stale and fractional-cent edits, and revokes only the payment record', () => {
  const { trip, key } = fixture();
  const first = pay(trip, key, '99');
  expect(() => pay(first, key, '101.20')).toThrow('付款记录已更新');
  for (const invalid of ['-1', '0', '10.005', '10000001', '2e2']) expect(() => parseBookingPaymentInput(invalid)).toThrow();
  const corrected = pay(first, key, '290.25', 9900);
  expect(paymentBudgetProjection(corrected)).toMatchObject({ paidMinor: 29025, remainingMinor: 0, projectedKnownMinor: 29025 });
  const revoked = setBookingPayment(corrected, key, null, 29025);
  expect(revoked.bookedIds).toEqual(trip.bookedIds);
  expect(paymentBudgetProjection(revoked)).toMatchObject({ paidMinor: 0, unrecordedBooked: 1, remainingMinor: 27000 });
});

it('shows off-budget paid amounts separately and refuses to guess a remaining amount for unallocated payments', () => {
  const { trip, key } = fixture(), partial = pay(trip, key, '80');
  const opaque = { ...partial, plan: { ...partial.plan, budget: [{ category: '门票', amount: 150, note: '旧记录无项目明细' }] } };
  expect(paymentBudgetProjection(opaque)).toMatchObject({ paidMinor: 8000, remainingMinor: null, unresolved: [expect.objectContaining({ key })] });
  const transport = structuredClone(trip);
  transport.draft.includeTransport = false;
  transport.bookedIds = [];
  transport.plan.bookings[0].category = 'transport';
  transport.plan.bookings[0].title = '往返列车车票';
  transport.plan.budget = [{ category: '餐饮', amount: 100, note: '' }];
  const railKey = bookingPaymentKey(bookingRows(transport)[0], transport.draft)!;
  const paidOutside = pay(transport, railKey, '90.05');
  expect(paymentBudgetProjection(paidOutside)).toMatchObject({ paidMinor: 9005, outsideMinor: 9005, budgetPaidMinor: 0, remainingMinor: 10000, projectedKnownMinor: 10000 });
  expect(paidOutside.bookedIds).toEqual([]);
});

it('keeps records backed up and keeps a changed option or removal from relinking the original payment', async () => {
  const { trip, key } = fixture(), paid = prepareTripWrite(pay(trip, key, '50'));
  const restored = await decodeTripBackup(await encodeTripBackup(paid));
  expect(restored.bookingPayments).toEqual(paid.bookingPayments);
  expect(paymentBudgetProjection(restored)).toMatchObject({ paidMinor: 5000, remainingMinor: 22000 });
  restored.bookedIds = [];
  restored.plan.bookings[0].options[0].name = '学生票';
  expect(bookingPaymentKey(bookingRows(restored)[0], restored.draft)).not.toBe(key);
  expect(paymentBudgetProjection(restored)).toMatchObject({ paidMinor: 5000, remainingMinor: null, unresolved: [expect.objectContaining({ title: '会展中心门票' })] });
  const removed = { ...restored, plan: applyAdjustmentPatch(restored.plan, { removeBookingIds: [restored.plan.bookings[0].id] }, []) };
  expect(paymentBudgetProjection(removed)).toMatchObject({ paidMinor: 5000, remainingMinor: null });
  expect(setBookingPayment(removed, key, null, 5000).bookingPayments).toEqual([]);
});

it('uses the selected lodging estimate to deduct actuals and keeps hotel deposits separate', () => {
  const trip = demoTrip(), row = bookingRows(trip).find(item => item.category === 'hotel')!;
  row.booking!.options[0].extras = [{ label: '可退入住押金', chargeType: 'refundable_deposit', unitPrice: 200, quantity: 1 }];
  const key = bookingPaymentKey(bookingRows(trip).find(item => item.category === 'hotel')!, trip.draft)!;
  expect(paymentBudgetProjection(trip).estimatedDepositsMinor).toBe(20000);
  const before = paymentBudgetProjection(trip).remainingMinor!;
  const paid = pay(trip, key, '150');
  expect(paymentBudgetProjection(paid)).toMatchObject({ paidMinor: 15000, budgetPaidMinor: 15000, remainingMinor: before - 15000, projectedKnownMinor: before, estimatedDepositsMinor: 20000 });
  const changedDates = { ...paid, draft: { ...paid.draft, startDate: '2090-06-01', endDate: '2090-06-03' } };
  expect(paymentBudgetProjection(changedDates)).toMatchObject({ paidMinor: 15000, remainingMinor: null });
});

it('records settlement and a confirmed fee reduction separately and restores both from a backup', async () => {
  const { trip, key } = fixture();
  trip.plan.budget[0].items![0].label = '可选游船 / 成人票';
  trip.draft.budgetHardLimit = true;
  trip.draft.budgetType = 'total';
  trip.draft.budget = 240;
  const partial = pay(trip, key, '125.37');
  const refund = { action: 'record', kind: 'refund', id: 'refund-1', amountMinor: 2510, basis: '退款通知', expectedForecastMinor: null } as const;
  const credit = { action: 'record', kind: 'credit', id: 'credit-1', amountMinor: 4000, basis: '服务费减免确认', expectedForecastMinor: 27000 } as const;
  const settled = editBookingLedger(partial, key, refund);
  expect(editBookingLedger(settled, key, refund)).toBe(settled);
  expect(() => editBookingLedger(settled, key, { ...refund, id: 'refund-2', amountMinor: 10028 })).toThrow('退款不能超过');
  expect(() => setBookingPayment(settled, key, null, 12537)).toThrow('已到账退款');
  expect(paymentBudgetProjection(settled)).toMatchObject({ paidMinor: 12537, refundMinor: 2510, netMinor: 10027, remainingMinor: 16973, projectedKnownMinor: 27000 });
  const ledger = prepareTripWrite(editBookingLedger(settled, key, credit));
  expect(ledger.schemaVersion).toBe(3);
  expect(ledger.plan.bookings).toEqual(partial.plan.bookings);
  expect(paymentBudgetProjection(ledger)).toMatchObject({ paidMinor: 12537, refundMinor: 2510, netMinor: 10027,
    appliedCreditMinor: 4000, remainingMinor: 12973, projectedKnownMinor: 23000 });
  expect(tripBudgetOverview(ledger)).toMatchObject({ amount: 230, gap: -10 });
  expect(tripMarkdown(ledger)).toContain('到账退款 ¥25.1 · 退款通知');
  expect(tripMarkdown(ledger)).toContain('费用冲减 ¥40 · 服务费减免确认');
  expect((await decodeTripBackup(await encodeTripBackup(ledger))).bookingPayments).toEqual(ledger.bookingPayments);
  const corrected = editBookingLedger(ledger, key, { action: 'remove', id: refund.id });
  expect(paymentBudgetProjection(corrected)).toMatchObject({ paidMinor: 12537, refundMinor: 0, appliedCreditMinor: 4000, projectedKnownMinor: 23000 });
});

it('keeps an unpaid credit and flags it for review if the original amount changes', () => {
  const { trip, key } = fixture();
  const credit = { action: 'record', kind: 'credit', id: 'credit-1', amountMinor: 4000, basis: '平台确认免收费用', expectedForecastMinor: 27000 } as const;
  const credited = editBookingLedger(trip, key, credit);
  expect(paymentBudgetProjection(credited)).toMatchObject({ paidMinor: 0, appliedCreditMinor: 4000, remainingMinor: 23000, unrecordedBooked: 1 });
  const changed = structuredClone(credited);
  changed.plan.budget[0].items![0].unitPrice -= 20;
  changed.plan.budget[0].amount = 230;
  changed.draft.budgetHardLimit = true;
  expect(paymentBudgetProjection(changed)).toMatchObject({ appliedCreditMinor: 0, remainingMinor: null, unappliedCredits: [expect.objectContaining({ key })] });
  expect(tripBudgetOverview(changed)).toMatchObject({ amount: 190, unknownCosts: 1 });
  expect(() => editBookingLedger(changed, key, { ...credit, id: 'credit-2' })).toThrow('原费用已变化');
  expect(() => parseSavedTrip({ ...credited, bookingPayments: [{ ...credited.bookingPayments![0], creditBaseMinor: 1 }] })).toThrow('备份格式不正确');
  const reversed = editBookingLedger(credited, key, { action: 'remove', id: credit.id });
  expect(reversed.bookingPayments).toEqual([]);
  expect(prepareTripWrite(reversed).schemaVersion).toBe(3);
});

it('keeps payment records on the actual planning adjustment entry point', async () => {
  const { trip } = fixture();
  trip.draft.endDate = trip.draft.startDate;
  trip.plan.days = trip.plan.days.slice(0, 1);
  const stored = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
  const previous = pay(stored, bookingPaymentKey(bookingRows(stored)[0], stored.draft)!, '50');
  const requirements = { ...previous.draft, budget: previous.draft.budget + 100 };
  const proposal = { ...previous.plan, summary: '按新增预算整理的行程。' };
  request.mockImplementation(async (_operation, body) => {
    const content = body.messages.map((message: { content: string }) => message.content).join(' ');
    const result = content.includes('你是行程调整验收员') ? { applied: true, issues: [] }
      : content.includes('把用户本次选定的调整变为明确要求') ? { operation: 'itinerary', instruction: '只增加预算', acceptance: ['已增加预算'], requirements: { budget: requirements.budget } } : proposal;
    return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] };
  });
  const adjusted = await generateTrip(requirements, { hasKey: true, hasAmapKey: false, searchEnabled: false, model: 'deepseek-flash' }, new AbortController().signal, () => {}, previous, '只增加预算');
  expect(adjusted.lastAdjustment?.disposition, adjusted.lastAdjustment?.issues.join(' / ')).toBe('committed');
  expect(adjusted.draft.budget).toBe(requirements.budget);
  expect(adjusted.bookingPayments).toEqual(previous.bookingPayments);
});
