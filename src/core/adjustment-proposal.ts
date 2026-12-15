import { hotelPropertyKey, selectedHotel } from './hotels';
import { segmentChoice } from './lodging';
import type { PlanningRun } from './planning-run';
import { withWriteVersion } from './trip-commits';
import { tripBudgetOverview } from './trip-budget';
import type { SavedTrip, TravelPlan } from './types';

/** Compare persisted objects regardless of object key order after IPC. */
function snapshotText(value: unknown) {
  return JSON.stringify(value, (_, child: unknown) => child && typeof child === 'object' && !Array.isArray(child)
    ? Object.fromEntries(Object.entries(child).sort(([left], [right]) => left.localeCompare(right)))
    : child);
}

function adoptedStays(trip: SavedTrip) {
  const segments = trip.plan.stay.segments;
  const choice = (selected: ReturnType<typeof selectedHotel> | ReturnType<typeof segmentChoice>) => selected && ({
    location: hotelPropertyKey(selected, trip.sources),
    bookingId: selected.booking.id, optionIndex: selected.optionIndex,
    name: selected.option.name, price: selected.option.price, basis: selected.option.priceBasis,
  });
  return segments?.length ? segments.map(segment => ({
    start: segment.checkIn, end: segment.checkOut, city: segment.city,
    ...choice(segmentChoice(trip.plan, segment, trip.draft)),
  })) : [{ start: trip.draft.startDate, end: trip.draft.endDate, city: trip.draft.destination, ...choice(selectedHotel(trip)) }];
}

export function needsProposalReview(run: PlanningRun, trip: SavedTrip) {
  if (!run.previous) return false;
  if (run.mode === 'hotel_review') return snapshotText(adoptedStays(run.previous)) !== snapshotText(adoptedStays(trip));
  const operation = trip.lastAdjustment?.operation || run.adjustment?.intent.operation || (typeof run.input === 'object' ? run.input.operation : undefined) || run.mode;
  return operation !== 'hotel_evidence' && operation !== 'booking_evidence';
}

export type ProposalBase = { state: 'current' | 'packing' | 'conflict'; message: string };
export function proposalBase(run: PlanningRun, current?: SavedTrip): ProposalBase {
  const { submission, result, previous } = run;
  if (!current || !result || current.id !== result.id || !submission || submission.review !== 'pending') return { state: 'conflict', message: '缺少可采用的当前行程或草案。' };
  if (current.updatedAt === submission.baseUpdatedAt) return { state: 'current', message: '' };
  if (previous?.updatedAt === submission.baseUpdatedAt && previous.id === current.id) {
    const { updatedAt: _before, packedItems: before, ...previousTrip } = previous;
    const { updatedAt: _after, packedItems: after, ...currentTrip } = current;
    const changed = [...new Set([...(before || []), ...(after || [])])].filter(item => (before || []).includes(item) !== (after || []).includes(item));
    if (changed.length && snapshotText(previousTrip) === snapshotText(currentTrip) && changed.every(item => result.plan.packing.includes(item))) {
      return { state: 'packing', message: '出行清单已有更新，采用时会保留这些勾选。' };
    }
  }
  return { state: 'conflict', message: '当前行程在调查期间已修改。可以从当前版本重新核对，或放弃这份草案。' };
}

/** Approval is checkpointed before sending the command that writes the trip. */
export function approvePlanningProposal(run: PlanningRun, current: SavedTrip) {
  const base = proposalBase(run, current);
  if (base.state === 'conflict') throw new Error(base.message);
  const { result, submission } = run;
  if (!result || submission?.review !== 'pending') throw new Error('没有待确认的草案。');
  if (base.state === 'packing') {
    const packedItems = current.packedItems?.filter(item => result.plan.packing.includes(item));
    run.result = withWriteVersion({ ...result, packedItems }, current.updatedAt);
    run.previous = structuredClone(current);
  }
  run.submission = { ...submission, baseUpdatedAt: current.updatedAt, review: 'approved' };
}

type Day = TravelPlan['days'][number];
function slots(day?: Day) {
  return day?.items.map(({ title, category, location, start, end, transport, bookingId, optionIndex }) => ({ title, category, location, start, end, transport, bookingId, optionIndex }));
}

export function proposalImpact(current: SavedTrip, result: SavedTrip) {
  const before = new Map(current.plan.days.map(day => [day.date, day]));
  const after = new Map(result.plan.days.map(day => [day.date, day]));
  const dates = [...new Set([...before.keys(), ...after.keys()])].sort();
  const days = dates.flatMap(date => {
    const from = before.get(date), to = after.get(date);
    return snapshotText([from?.city, slots(from)]) === snapshotText([to?.city, slots(to)]) ? [] : [{ date, before: from, after: to }];
  });
  const options = (trip: SavedTrip) => {
    const selections = trip.plan.bookings.flatMap(booking => booking.options.flatMap((option, index) =>
      option.selected ? [[`${booking.id}:${index}`, `${booking.title} · ${option.name}`] as const] : []));
    return new Map(selections);
  };
  const existing = options(current), changed = options(result);
  const removals = [...existing].filter(([key, value]) => changed.get(key) !== value).map(([, value]) => value);
  const additions = [...changed].filter(([key, value]) => existing.get(key) !== value).map(([, value]) => value);
  const stayPeriod = ({ start, end, city }: ReturnType<typeof adoptedStays>[number]) => `${start} 至 ${end} · ${city}`;
  const oldStays = new Map(adoptedStays(current).map(stay => [stayPeriod(stay), stay]));
  const newStays = new Map(adoptedStays(result).map(stay => [stayPeriod(stay), stay]));
  const stayChanges = [...new Set([...oldStays.keys(), ...newStays.keys()])].flatMap(period => {
    const from = oldStays.get(period), to = newStays.get(period);
    return snapshotText(from) === snapshotText(to) ? [] : [{ period, before: from, after: to }];
  });
  const routeChanged = days.some(({ before, after }) => snapshotText(slots(before)?.map(item => [item.start, item.end, item.location, item.transport])) !== snapshotText(slots(after)?.map(item => [item.start, item.end, item.location, item.transport]))) || stayChanges.some(({ before, after }) => before?.location !== after?.location);
  const issues = [...new Set([...result.lastAdjustment?.issues || [], ...result.checks.filter(check => check.severity !== 'info').map(check => check.message)])];
  return { beforeBudget: tripBudgetOverview(current), afterBudget: tripBudgetOverview(result), days, removals, additions, stayChanges, routeChanged, issues };
}
