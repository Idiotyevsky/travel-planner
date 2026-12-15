import { sameJson } from '../src/core/scoped-trip-change';

type Document = Record<string, unknown>;
const object = (value: unknown): Document => value && typeof value === 'object' && !Array.isArray(value) ? value as Document : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const documents = (value: unknown) => list(value).map(object);

function orderDetails(plan: Document, booking: Document) {
  const options = documents(booking.options).map(option => {
    const service = object(option.transportService);
    return [option.name, option.selected === true, option.url || '', option.price ?? null, option.priceBasis ?? 'unknown',
      service.mode, service.operator, service.serviceId, service.fareClass, service.departure, service.arrival];
  });
  const stays = documents(object(plan.stay).segments).filter(stay => stay.bookingId === booking.id)
    .map(stay => [stay.checkIn, stay.checkOut, stay.city, stay.optionIndex]);
  const activities = documents(plan.days).flatMap(day => documents(day.items).filter(item => item.bookingId === booking.id)
    .map(item => [day.date, item.start, item.end, item.title, item.location, item.transport, item.optionIndex, item.cost ?? null]));
  return [booking.title, booking.category, booking.city || '', booking.url || '', options, stays, activities];
}

function ownedCosts(plan: Document, booking: Document) {
  const options = documents(booking.options);
  const ids = new Set(options.map(option => option.costId).filter((id): id is string => typeof id === 'string' && id.length > 0));
  const extras = new Set(options.flatMap(option => documents(option.extras).map(fee => fee.costId)));
  return documents(plan.budget).flatMap(row => documents(row.items)).filter(line => typeof line.costId === 'string' &&
    (ids.has(line.costId) || extras.has(line.costId) || [...ids].some(id => String(line.costId).startsWith(id + ':extra:'))))
    .map(line => [line.costId, line.unitPrice, line.quantity]).sort((left, right) => String(left[0]).localeCompare(String(right[0])));
}

export function assertPlanningOrders(previous: Document, next: Document) {
  const payments = documents(previous.bookingPayments);
  if (!sameJson(payments, documents(next.bookingPayments))) throw new Error('方案不能改写已有实付、退款或冲减记录。');
  const before = object(previous.plan), after = object(next.plan);
  const original = documents(before.bookings), proposed = documents(after.bookings);
  const booked = (trip: Document, bookings: Document[]) => [...new Set(list(trip.bookedIds)
    .filter((id): id is string => typeof id === 'string' && bookings.some(booking => booking.id === id)))].sort();
  const bookedIds = booked(previous, original);
  if (!sameJson(bookedIds, booked(next, proposed))) throw new Error('方案不能改写已有预订状态。');
  const locked = new Set([...bookedIds, ...payments.map(payment => payment.bookingId)]);
  for (const booking of original.filter(booking => locked.has(booking.id))) {
    const matches = proposed.filter(candidate => candidate.id === booking.id);
    if (matches.length !== 1 || !sameJson(orderDetails(before, booking), orderDetails(after, matches[0]))) {
      throw new Error('方案不能改写已有预订或账目的项目、金额或使用日期。');
    }
    const budgetScopeChanged = booking.category === 'transport' && object(previous.draft).includeTransport !== object(next.draft).includeTransport;
    if (!budgetScopeChanged && !sameJson(ownedCosts(before, booking), ownedCosts(after, booking))) {
      throw new Error('方案不能改写已有预订或账目的费用明细。');
    }
  }
}
