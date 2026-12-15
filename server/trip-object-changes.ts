import { TripObjectConflict, type TripObjectChange, type TripObjectIntent } from '../src/core/trip-object-change';
import { tripSchemaVersion } from '../src/core/types';

type Document = Record<string, unknown>;
type Target = [TripObjectIntent['kind'], string, string | null, number];
export type TripObjectHistory = { revision: number; versions: [string, number][]; targets: Target[] };

const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const record = (value: unknown): Document => value && typeof value === 'object' && !Array.isArray(value) ? value as Document : {};
const key = (kind: Target[0], id: string) => JSON.stringify([kind, id]);

function targets(trip: Document, revision: number): Target[] {
  const plan = record(trip.plan);
  const draft = record(trip.draft);
  const packed = new Set(array(trip.packedItems)), booked = new Set(array(trip.bookedIds));
  const packing = array(plan.packing).filter((item): item is string => typeof item === 'string')
    .map((item): Target => ['packing', item, JSON.stringify([Number(packed.has(item))]), revision]);
  const bookings = array(plan.bookings).map(record).filter(booking => typeof booking.id === 'string').map((booking): Target => {
    const selected = array(booking.options).flatMap((value, index) => {
      const option = record(value);
      return option.selected === true || option.selected === 1 ? [[index, option.name, option.url]] : [];
    });
    const stays = array(record(plan.stay).segments).map(record).filter(stay => stay.bookingId === booking.id)
      .map(stay => [stay.checkIn, stay.checkOut, stay.city, stay.optionIndex]);
    const visits = array(plan.days).map(record).flatMap(day => array(day.items).map(record)
      .filter(item => item.bookingId === booking.id).map(item => [day.date, item.start, item.end, item.location, item.optionIndex]));
    return ['booking', booking.id as string, JSON.stringify([Number(booked.has(booking.id)), booking.title, booking.category, booking.city, booking.url,
      draft.startDate, draft.endDate, draft.travelers, draft.roomCount, selected, stays, visits]), revision];
  });
  return [...packing, ...bookings];
}

export function legacyObjectHistory(trip: Document): TripObjectHistory {
  return { revision: 0, versions: [[String(trip.updatedAt), 0]], targets: targets(trip, 0) };
}

export function advanceObjectHistory(previous: TripObjectHistory | undefined, trip: Document): TripObjectHistory {
  const revision = (previous?.revision ?? 0) + 1;
  const before = new Map(previous?.targets.map(target => [key(target[0], target[1]), target]));
  const current = targets(trip, revision).map(target => {
    const id = key(target[0], target[1]), prior = before.get(id);
    before.delete(id);
    return prior?.[2] === target[2] ? prior : target;
  });
  for (const target of before.values()) current.push(target[2] === null ? target : [target[0], target[1], null, revision]);
  return { revision, versions: [...previous?.versions || [], [String(trip.updatedAt), revision]], targets: current };
}

export function applyTripObjectChange(trip: Document, history: TripObjectHistory, change: TripObjectChange) {
  const base = history.versions.find(([timestamp]) => timestamp === change.baseUpdatedAt)?.[1];
  const target = history.targets.find(([kind, id]) => kind === change.kind && id === change.objectId);
  if (base === undefined || !target || target[2] === null || target[3] > base) throw new TripObjectConflict(change);
  if (Number(trip.schemaVersion ?? 1) > tripSchemaVersion) throw new Error('此行程需要新版应用，现有记录已保留。');
  const field = change.kind === 'packing' ? 'packedItems' : 'bookedIds';
  if (!Array.isArray(trip[field]) && !(change.kind === 'packing' && trip[field] === undefined)) throw new Error('行程项目状态格式异常，现有记录已保留。');
  const values = array(trip[field]);
  if (values.includes(change.objectId) === change.checked) return { trip, history };
  const next = { ...trip, [field]: change.checked ? [...values, change.objectId] : values.filter(value => value !== change.objectId),
    updatedAt: new Date(Math.max(Date.now(), Date.parse(String(trip.updatedAt)) + 1)).toISOString() };
  return { trip: next, history: advanceObjectHistory(history, next) };
}
