import { bookingDepositLines, includeBookingCharge } from './booking-charges';
import { bookingRows, type BookingRow } from './booking-workbench';
import { budgetCategory } from './budget-category';
import { contingencyAmount, spendingRows } from './budget-limits';
import { bookingPaymentSchema, budgetKnownAmount, maxBookingPaymentMinor, bookingLedgerSchemaVersion, type BookingLedgerEntry, type BookingPayment, type ExpenseLine, type SavedTrip, type TripDraft } from './types';

const minor = (amount: number) => Math.round(amount * 100);
const expenseRows = (trip: SavedTrip) => spendingRows(trip.plan, trip.draft);
const sort = (values: string[]) => values.sort();

/** The key deliberately leaves out prices and evidence, so refreshing quotes
 * does not relink payments to a different order. */
export function bookingPaymentKey(row: BookingRow, draft: Pick<TripDraft, 'startDate' | 'endDate'>): string | undefined {
  const booking = row.booking;
  if (!booking) return;
  const options = booking.options.filter(option => option.selected);
  const fallbackDates = draft.startDate + '—' + draft.endDate;
  const optionName = (option: NonNullable<BookingRow['option']>) => {
    const sameName = booking.options.filter(candidate => candidate.name === option.name);
    return sameName.length > 1 ? JSON.stringify([option.name, sameName.indexOf(option)]) : option.name;
  };
  const scope = row.stays?.length
    ? sort(row.stays.map(stay => JSON.stringify([stay.date || fallbackDates, stay.choice])))
    : [row.dates.length ? sort([...row.dates]) : [fallbackDates], sort((options.length ? options : row.option ? [row.option] : []).map(optionName))];
  return JSON.stringify([booking.id, row.category, row.title, scope]);
}

export function parseBookingPaymentInput(input: string) {
  const parts = input.trim().match(/^(\d{1,8})(?:\.(\d{1,2}))?$/);
  const amount = parts ? Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0')) : 0;
  if (amount <= 0 || amount > maxBookingPaymentMinor) throw new Error('请填写大于 0、至多两位小数的人民币金额。');
  return amount;
}

const entryTotal = (payment: BookingPayment | undefined, kind: BookingLedgerEntry['kind']) =>
  (payment?.entries || []).reduce((sum, entry) => entry.kind === kind ? sum + entry.amountMinor : sum, 0);

export const netBookingPayment = (payment: BookingPayment) => payment.amountMinor - entryTotal(payment, 'refund');
export const ledgerEntryLabels = { refund: '到账退款', credit: '费用冲减' } as const;

export type BookingLedgerEdit =
  | { action: 'payment'; amountMinor: number | null; expectedAmountMinor: number | null }
  | { action: 'record'; id: string; kind: BookingLedgerEntry['kind']; amountMinor: number; basis: string; expectedForecastMinor: number | null }
  | { action: 'remove'; id: string };

function saveRecord(trip: SavedTrip, key: string, raw: unknown | null) {
  const records = trip.bookingPayments || [];
  const others = records.filter(record => record.key !== key);
  if (raw === null) return { ...trip, bookingPayments: others };
  if (others.length >= 200) throw new Error('这份旅行的账目已达上限。');
  const payment = bookingPaymentSchema.safeParse(raw);
  if (!payment.success) throw new Error('金额、订购项目或记录依据无效，请核对后重新保存。');
  return {
    ...trip,
    ...(payment.data.entries ? { schemaVersion: Math.max(trip.schemaVersion || 1, bookingLedgerSchemaVersion) } : {}),
    bookingPayments: records.some(record => record.key === key)
      ? records.map(record => record.key === key ? payment.data : record) : [...records, payment.data],
  };
}

function paymentIdentity(trip: SavedTrip, key: string, existing?: BookingPayment) {
  if (existing) return existing;
  const row = bookingRows(trip).find(value => bookingPaymentKey(value, trip.draft) === key);
  if (!row?.booking) throw new Error('订购项目或适用日期已改变，请重新打开详情后核对。');
  return {
    key, bookingId: row.booking.id, category: row.category, title: row.title.trim().slice(0, 500) || '订购项目',
    detail: [row.dates.length ? row.dates.join('、') : trip.draft.startDate + '—' + trip.draft.endDate, row.choice].join(' · ').slice(0, 1200),
  };
}

export function setBookingPayment(trip: SavedTrip, key: string, amountMinor: number | null, expectedAmountMinor: number | null): SavedTrip {
  const existing = trip.bookingPayments?.find(payment => payment.key === key);
  if ((existing?.amountMinor || null) !== expectedAmountMinor) throw new Error('付款记录已更新，请重新打开详情后核对。');
  if ((existing?.amountMinor || null) === amountMinor) return trip;
  if ((amountMinor || 0) < entryTotal(existing, 'refund')) throw new Error('实付总额不能低于已到账退款，请先核对退款记录。');
  if (amountMinor === null && !existing?.entries?.length) return saveRecord(trip, key, null);
  return saveRecord(trip, key, { ...paymentIdentity(trip, key, existing), amountMinor: amountMinor || 0, recordedAt: new Date().toISOString() });
}

function lodgingAttribution(expenses: ReturnType<typeof expenseRows>, rows: BookingRow[]) {
  const lodging = expenses.filter(row => budgetCategory(row.category) === 'lodging');
  const current = rows.filter(row => row.category === 'hotel' && row.stays?.length);
  if (lodging.length !== 1 || lodging[0].amount === null || !current.length || current.some(row => row.amount === null)) return new Map<string, number>();
  const split = current.reduce((sum, row) => sum + minor(row.amount!), 0);
  if (split !== minor(lodging[0].amount)) return new Map<string, number>();
  return new Map(current.map(row => [row.key, minor(row.amount!)]));
}

function linkedBookingForecast(lines: ExpenseLine[], row: BookingRow): number | undefined {
  const option = row.option;
  if (!option?.costId) return;
  const id = option.costId;
  const extras = new Set(option.extras?.flatMap(extra => extra.costId ? [extra.costId] : []));
  const linked = lines.filter(line => line.costId === id || (line.costId &&
    (extras.has(line.costId) || line.costId.startsWith(id + ':extra:')) && includeBookingCharge(line)));
  if (linked.filter(line => line.costId === id).length !== 1 || new Set(linked.map(line => line.costId)).size !== linked.length) return;
  return minor(linked.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0));
}

function outsideBudget(trip: SavedTrip, row: BookingRow) {
  return row.category === 'transport' && !trip.draft.includeTransport && budgetCategory(row.title) !== 'local';
}

export function bookingLedgerForecasts(trip: SavedTrip, rows = bookingRows(trip)) {
  const expenses = expenseRows(trip), lodging = lodgingAttribution(expenses, rows), forecasts = new Map<string, number>();
  const lines = expenses.flatMap(item => item.items || []);
  for (const row of rows) {
    const key = bookingPaymentKey(row, trip.draft);
    if (key === undefined || outsideBudget(trip, row)) continue;
    const forecast = row.category === 'hotel' ? lodging.get(row.key) : linkedBookingForecast(lines, row);
    if (forecast !== undefined) forecasts.set(key, forecast);
  }
  return forecasts;
}

export function editBookingLedger(trip: SavedTrip, key: string, edit: BookingLedgerEdit): SavedTrip {
  if (edit.action === 'payment') return setBookingPayment(trip, key, edit.amountMinor, edit.expectedAmountMinor);
  const existing = trip.bookingPayments?.find(payment => payment.key === key);
  const entries = existing?.entries || [];
  if (edit.action === 'remove') {
    if (!existing || !entries.some(entry => entry.id === edit.id)) return trip;
    const remaining = entries.filter(entry => entry.id !== edit.id);
    if (!remaining.length && existing.amountMinor === 0) return saveRecord(trip, key, null);
    return saveRecord(trip, key, { ...existing, entries: remaining.length ? remaining : undefined,
      creditBaseMinor: remaining.some(entry => entry.kind === 'credit') ? existing.creditBaseMinor : undefined });
  }
  const duplicate = entries.find(entry => entry.id === edit.id);
  if (duplicate) {
    if (duplicate.kind === edit.kind && duplicate.amountMinor === edit.amountMinor && duplicate.basis === edit.basis.trim()) return trip;
    throw new Error('这次记账已保存了另一笔金额，请重新打开详情后核对。');
  }
  if (entries.length >= 50) throw new Error('这项订购的退款和冲减记录已达上限。');
  let creditBaseMinor = existing?.creditBaseMinor;
  if (edit.kind === 'refund') {
    if (!existing || edit.amountMinor > netBookingPayment(existing)) throw new Error('退款不能超过本项尚未退回的实付金额。');
  } else {
    const current = bookingLedgerForecasts(trip).get(key);
    if (!current || current !== edit.expectedForecastMinor || (creditBaseMinor !== undefined && current !== creditBaseMinor)) {
      throw new Error('原费用已变化或缺少可核对的金额，请核对现有冲减和本次费用后重试。');
    }
    if (edit.amountMinor + entryTotal(existing, 'credit') > current) throw new Error('累计冲减不能超过这项费用的原金额。');
    creditBaseMinor = current;
  }
  const recordedAt = new Date().toISOString();
  return saveRecord(trip, key, {
    ...paymentIdentity(trip, key, existing), amountMinor: existing?.amountMinor ?? 0, recordedAt: existing?.recordedAt ?? recordedAt,
    creditBaseMinor, entries: [...entries, { id: edit.id, kind: edit.kind, amountMinor: edit.amountMinor, basis: edit.basis, recordedAt }],
  });
}

function estimatedDepositMinor(rows: BookingRow[]) {
  return rows.reduce((sum, row) => {
    const options = row.stays?.length ? row.stays.map(stay => stay.option)
      : row.category !== 'hotel' && row.booking ? row.booking.options.filter(option => option.selected || (row.booked && row.booking?.options.length === 1)) : [];
    return sum + options.reduce((value, option) => value + bookingDepositLines(option).reduce((sub, line) => sub + minor(line.unitPrice * line.quantity), 0), 0);
  }, 0);
}

export function paymentBudgetProjection(trip: SavedTrip, rows = bookingRows(trip)) {
  const records = trip.bookingPayments || [];
  const bookingByKey = new Map(rows.map(row => [bookingPaymentKey(row, trip.draft), row]));
  const forecasts = records.length ? bookingLedgerForecasts(trip, rows) : new Map<string, number>();
  let paidMinor = 0, budgetPaidMinor = 0, outsideMinor = 0, refundMinor = 0, appliedCreditMinor = 0, appliedMinor = 0;
  let possibleCreditMinor = 0;
  const unresolved: BookingPayment[] = [];
  const unappliedCredits: BookingPayment[] = [];
  for (const record of records) {
    paidMinor += record.amountMinor;
    const net = netBookingPayment(record);
    refundMinor += record.amountMinor - net;
    const row = bookingByKey.get(record.key);
    const forecast = forecasts.get(record.key);
    const credit = entryTotal(record, 'credit');
    const matchedCredit = forecast !== undefined && forecast === record.creditBaseMinor ? credit : 0;
    if (credit !== matchedCredit) unappliedCredits.push(record);
    if (row && outsideBudget(trip, row)) {
      outsideMinor += net;
      continue;
    }
    if (forecast === undefined) { if (net > 0) unresolved.push(record); continue; }
    if (credit !== matchedCredit) possibleCreditMinor += Math.max(net, forecast) - Math.max(net, forecast - credit);
    appliedCreditMinor += matchedCredit;
    appliedMinor += Math.min(net, forecast - matchedCredit);
    budgetPaidMinor += net;
  }
  const spend = expenseRows(trip);
  const forecastMinor = minor(spend.reduce((sum, row) => sum + budgetKnownAmount(row), 0));
  const remainingMinor = unresolved.length || unappliedCredits.length || appliedMinor + appliedCreditMinor > forecastMinor
    ? null : forecastMinor - appliedCreditMinor - appliedMinor;
  return {
    paidMinor, refundMinor, netMinor: paidMinor - refundMinor, appliedCreditMinor, unappliedCredits, possibleCreditMinor,
    budgetPaidMinor, outsideMinor, remainingMinor, unresolved, estimatedDepositsMinor: estimatedDepositMinor(rows),
    overageMinor: budgetPaidMinor - appliedMinor,
    projectedKnownMinor: remainingMinor === null ? null : budgetPaidMinor + remainingMinor,
    hasKnownForecast: spend.some(row => row.amount !== null || budgetKnownAmount(row) > 0),
    hasMissingForecast: spend.some(row => row.amount === null || row.incomplete || !!row.unpricedItems?.length),
    contingencyMinor: minor(contingencyAmount(trip.plan)),
    unrecordedBooked: rows.filter(row => row.booked && !records.some(record => record.amountMinor > 0 && record.key === bookingPaymentKey(row, trip.draft))).length,
  };
}
