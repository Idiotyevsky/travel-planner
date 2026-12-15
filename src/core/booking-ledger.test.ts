import { expect, it } from 'vitest';
import { reconcileBookingCosts } from './booking-ledger';
import { bookingRows } from './booking-workbench';
import { demoTrip } from './demo';
import { tripMarkdown } from './export';
import { parseSavedTrip } from './storage';
import { bookingOptionSchema } from './types';
import { estimatedTotal } from './validation';
import { hotelDecisionInputKey } from './hotel-facts';

function ticketTrip() {
  const trip = demoTrip();
  trip.draft.travelers = 2;
  const ticket = trip.plan.bookings.find(booking => booking.category === 'ticket')!;
  ticket.title = '会展中心门票';
  const adult = bookingOptionSchema.parse({
    name: '普通成人票', selected: true, price: 100, priceType: 'estimate', priceBasis: 'person',
    extras: [
      { label: '固定服务费', unitPrice: 50, quantity: 1, inclusion: 'required' },
      { label: '另选语音导览', unitPrice: 20, quantity: 2, inclusion: 'optional' },
      { label: '已含税费', unitPrice: 9, quantity: 2, inclusion: 'included' },
      { label: '可退设备押金', unitPrice: 100, quantity: 1, chargeType: 'refundable_deposit' },
    ],
  });
  ticket.options = [adult];
  trip.plan.bookings = [ticket];
  trip.plan.budget = [{ category: '门票', amount: 200, note: '', items: [{ label: '普通成人票', unitPrice: 100, quantity: 2 }] }];
  for (const day of trip.plan.days.slice(0, 2)) {
    day.items[0].bookingId = ticket.id;
    day.items[0].cost = 200;
  }
  return { trip, ticket, adult };
}

it('F03 uses one base amount and mandatory fee across projected cost, budget, day and exports', () => {
  const { trip, adult } = ticketTrip();
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  const initial = structuredClone(trip.plan);
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  expect(trip.plan).toEqual(initial);
  expect(estimatedTotal(trip.plan)).toBe(250);
  const lines = trip.plan.budget[0].items!;
  expect(lines.map(line => [line.unitPrice, line.quantity])).toEqual([[100, 2], [50, 1]]);
  expect(lines[0].costId).toBe(adult.costId);
  expect(bookingRows(trip)[0].amount).toBe(250);
  expect(trip.plan.days[0].items[0].cost).toBe(250);
  expect(trip.plan.days[1].items[0]).toMatchObject({ cost: null, costIncludedAt: trip.plan.days[0].date });
  const markdown = tripMarkdown(trip);
  expect(markdown).toContain('全部适用人数预计合计：¥250');
  expect(markdown).toContain('参考费用 ¥250');
  expect(markdown).toContain('固定服务费：¥50 × 1');
  expect(markdown).toContain('单列资金占用');
  expect(estimatedTotal(parseSavedTrip(JSON.parse(JSON.stringify(trip))).plan)).toBe(250);
});

it('claims a matching pre-existing extra once and updates explicit opt-in', () => {
  const { trip, adult } = ticketTrip();
  trip.plan.budget[0].items!.push({ label: '固定服务费', unitPrice: 50, quantity: 1 });
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  expect(estimatedTotal(trip.plan)).toBe(250);
  adult.extras![1].selected = true;
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  expect(estimatedTotal(trip.plan)).toBe(290);
  expect(bookingRows(trip)[0].amount).toBe(290);
});

it('preserves the ledger quantity of a recorded purchase and drops an unbooked obsolete choice', () => {
  const { trip, adult, ticket } = ticketTrip();
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  trip.bookedIds = [ticket.id];
  trip.draft.travelers = 3;
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft, trip.bookedIds);
  expect(estimatedTotal(trip.plan)).toBe(250);
  expect(bookingRows(trip)[0].amount).toBe(250);
  trip.bookedIds = [];
  adult.selected = false;
  ticket.options.unshift(bookingOptionSchema.parse({ name: '团体票', selected: true, price: 200, priceType: 'estimate', priceBasis: 'total' }));
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  expect(estimatedTotal(trip.plan)).toBe(200);
  expect(trip.plan.budget.flatMap(row => row.items || []).map(line => line.costId)).not.toContain(adult.costId);
});

it('adds a provably missing budget row while preserving an opaque legacy subtotal', () => {
  const { trip } = ticketTrip();
  trip.plan.budget = [{ category: '餐饮', amount: 90, note: '' }];
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  expect(estimatedTotal(trip.plan)).toBe(340);
  trip.plan.budget = [{ category: '门票', amount: 380, note: '旧记录未展开小计' }];
  const checks = reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  expect(estimatedTotal(trip.plan)).toBe(380);
  expect(checks.some(check => check.code === 'booking_cost_ambiguous')).toBe(true);
  trip.plan.budget = [{ category: '门票', amount: 200, note: '旧记录只列两张票的金额' }];
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  expect(estimatedTotal(trip.plan)).toBe(250);
});

it('quarantines a rejected amount and does not recreate it from budget or nearby evidence', () => {
  const { trip, adult } = ticketTrip();
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  adult.price = null;
  adult.priceType = 'unknown';
  adult.priceIssue = 'currency_unverified';
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  const pending = structuredClone(trip.plan.budget);
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  expect(trip.plan.budget).toEqual(pending);
  expect(trip.plan.budget[0]).toMatchObject({ amount: null, items: [], unpricedItems: [{ costId: adult.costId, label: '普通成人票', quantity: 2 }] });
  const reopened = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
  expect(reopened.plan.budget).toEqual(pending);
  expect(bookingRows(trip)[0].amount).toBeNull();
  expect(trip.plan.days[0].items[0].cost).toBeNull();
});

it('uses the reconciled budget to check a saved hotel comparison on the first read', () => {
  const { trip } = ticketTrip();
  trip.plan.hotelDecision = { version: 1, status: 'insufficient', inputKey: hotelDecisionInputKey(trip), decidedAt: trip.createdAt,
    facts: [], comparisons: [], commutes: [], gaps: [], requirements: [], reason: '等待补齐住宿选项' };
  const reopened = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
  expect(estimatedTotal(reopened.plan)).toBe(250);
  expect(reopened.plan.hotelDecision?.status).toBe('stale');
  expect(parseSavedTrip(JSON.parse(JSON.stringify(reopened))).plan.hotelDecision).toEqual(reopened.plan.hotelDecision);
});
