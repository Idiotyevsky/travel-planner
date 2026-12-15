import { budgetCategory } from './budget-category';
import { budgetOverview, isOutsideBudgetLabel } from './budget-limits';
import { bookingPaymentKey, netBookingPayment, paymentBudgetProjection } from './booking-payments';
import { bookingRows, type BookingRow } from './booking-workbench';
import type { SavedTrip } from './types';
import { withoutUnsettledFareCosts } from './booking-fares';
import { hasChildren } from './travel-party';
import { hotelQuoteChecks } from './hotel-quotes';

function withinCurrentBudget(row: BookingRow, trip: SavedTrip) {
  if (!row.booking || isOutsideBudgetLabel(row.title)) return false;
  if (row.category === 'hotel' && !row.stays?.length) return false;
  if (row.category !== 'hotel' && !row.booked && !row.booking.options.some(option => option.selected)) return false;
  if (row.category === 'transport' && !trip.draft.includeTransport && budgetCategory(row.title) !== 'local') return false;
  const ids = new Set(row.booking.options.filter(option => option.selected || option === row.option).flatMap(option => option.costId || []));
  return !trip.plan.budget.some(expense => isOutsideBudgetLabel(expense.category) &&
    (row.title.length >= 3 && expense.category.includes(row.title) || [...(expense.items || []), ...(expense.unpricedItems || [])].some(line => !!line.costId && ids.has(line.costId))));
}

export function tripBudgetOverview(trip: SavedTrip) {
  const family = hasChildren(trip.draft);
  const forecast = trip.draft.budgetHardLimit || family ? withoutUnsettledFareCosts(trip) : { plan: trip.plan, unknowns: 0 };
  const unknowns = forecast.unknowns + (family ? hotelQuoteChecks(trip).filter(check => check.code === 'hotel_party_quote').length : 0);
  if (!trip.bookingPayments?.length) return budgetOverview(forecast.plan, trip.draft, { overage: 0, paidFloor: 0, unknowns });
  const rows = bookingRows(trip), paid = paymentBudgetProjection(trip, rows);
  const inBudget = new Set(rows.filter(row => withinCurrentBudget(row, trip)).map(row => bookingPaymentKey(row, trip.draft)));
  const paidFloor = paid.unresolved.reduce((sum, record) => sum + (inBudget.has(record.key) ? netBookingPayment(record) : 0), paid.budgetPaidMinor);
  // Unallocated receipts can cover the same expenses as old estimate rows.
  // Use the independent actual floor to avoid counting those expenses twice.
  const pending = new Set([...paid.unresolved, ...paid.unappliedCredits].map(record => record.key));
  // The hard-cap lower bound allows for a still-plausible reduction. The pending
  // adjustment keeps it from being counted as a confirmed credit.
  const credit = paid.appliedCreditMinor + (trip.draft.budgetHardLimit ? paid.possibleCreditMinor : 0);
  return budgetOverview(forecast.plan, trip.draft, { overage: paid.overageMinor / 100, paidFloor: paidFloor / 100,
    unknowns: pending.size + unknowns, credit: credit / 100 });
}
