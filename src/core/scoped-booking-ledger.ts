import { bookingLedgerSchemaVersion, bookingPaymentSchema, type BookingPayment } from './types';

type Document = Record<string, unknown>;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const field = (value: unknown, key: string) => value && typeof value === 'object' ? (value as Document)[key] : undefined;
const identity = ({ bookingId, title, category, detail }: BookingPayment) => JSON.stringify([bookingId, title, category, detail]);

function boundToBooking(trip: Document, payment: BookingPayment) {
  let key: unknown;
  try { key = JSON.parse(payment.key); } catch { return false; }
  if (!Array.isArray(key) || key.length !== 4 || !Array.isArray(key[3]) || key[0] !== payment.bookingId || key[1] !== payment.category) return false;
  const [id, category, title] = key;
  const bookings = list(field(trip.plan, 'bookings')).filter(booking => field(booking, 'id') === id);
  return bookings.length === 1 && field(bookings[0], 'category') === category && field(bookings[0], 'title') === title;
}

/** Materialize exactly one user edit, retaining raw fields on untouched records and entries. */
export function applyBookingLedgerRecord(trip: Document, key: string, value: unknown | undefined): Document | undefined {
  const records = list(trip.bookingPayments);
  const matches = records.filter(record => field(record, 'key') === key);
  if (matches.length > 1) return;
  const raw = matches[0];
  const previous = raw ? bookingPaymentSchema.safeParse(raw) : undefined;
  if (previous && !previous.success) return;
  const old = previous?.data, priorEntries = old?.entries || [];
  if (value === undefined) {
    if (!old) return trip;
    if (priorEntries.length && !(old.amountMinor === 0 && priorEntries.length === 1 && priorEntries[0].kind === 'credit')) return;
    return { ...trip, bookingPayments: records.filter(record => record !== raw) };
  }
  const parsed = bookingPaymentSchema.safeParse(value);
  if (!parsed.success || parsed.data.key !== key) return;
  const incoming = parsed.data, entries = incoming.entries || [];
  if (!old) {
    const startsWithCredit = incoming.amountMinor === 0 && entries.length === 1 && entries[0].kind === 'credit';
    if (records.length >= 200 || !boundToBooking(trip, incoming) || !startsWithCredit && !(incoming.amountMinor > 0 && !entries.length)) return;
  } else {
    if (identity(old) !== identity(incoming)) return;
    if (JSON.stringify(old) === JSON.stringify(incoming)) return trip;
    const retained = priorEntries.filter(entry => entries.some(next => next.id === entry.id));
    const oldIds = new Set(priorEntries.map(entry => entry.id));
    const remaining = entries.filter(entry => oldIds.has(entry.id));
    if (JSON.stringify(retained) !== JSON.stringify(remaining)) return;
    const delta = priorEntries.length + entries.length - retained.length * 2;
    const grossUnchanged = incoming.amountMinor === old.amountMinor;
    if (delta !== (grossUnchanged ? 1 : 0) || grossUnchanged && incoming.recordedAt !== old.recordedAt) return;
    if (entries.length > priorEntries.length && oldIds.has(entries[entries.length - 1].id)) return;
    if (old.creditBaseMinor !== undefined && incoming.creditBaseMinor !== undefined && old.creditBaseMinor !== incoming.creditBaseMinor) return;
  }
  const record: Document = { ...(raw as Document | undefined), ...incoming };
  if (entries.length) {
    const rawEntries = list(field(raw, 'entries'));
    record.entries = entries.map(entry => rawEntries.find(older => field(older, 'id') === entry.id) || entry);
  } else delete record.entries;
  if (!incoming.creditBaseMinor) delete record.creditBaseMinor;
  return { ...trip, bookingPayments: raw ? records.map(value => value === raw ? record : value) : [...records, record],
    ...(entries.length ? { schemaVersion: Math.max(Number(trip.schemaVersion ?? 1), bookingLedgerSchemaVersion) } : {}) };
}
