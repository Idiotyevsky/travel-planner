import { expenseTotal, isRefundableDeposit, type ExpenseLine, type PartyFareLine, type TravelPlan } from './types';

type Option = TravelPlan['bookings'][number]['options'][number];

export function bookingChargeKind(line: ExpenseLine): 'required' | 'selected_optional' | 'optional' | 'included' | 'deposit' {
  if (isRefundableDeposit(line)) return 'deposit';
  if (line.inclusion === 'included' || line.inclusion === 'required') return line.inclusion;
  if (line.inclusion === 'optional') return line.selected === true ? 'selected_optional' : 'optional';
  // Older extras describe the charge in their label rather than in a field.
  if (/^(?:已含|已包含|已计入)|(?:已含|已计入|已包含在)(?:票价|车费|房费|房价|总价)/.test(line.label)) return 'included';
  if (/^(?:可选|另选|自选|自愿)/.test(line.label)) return line.selected === true ? 'selected_optional' : 'optional';
  return 'required';
}

export function includeBookingCharge(line: ExpenseLine): boolean {
  const kind = bookingChargeKind(line);
  return kind === 'required' || kind === 'selected_optional';
}

export function bookingExtraLines(option: Option) {
  return (option.extras || []).filter(includeBookingCharge);
}

export function bookingDepositLines(option: Option) {
  return (option.extras || []).filter(line => isRefundableDeposit(line) && line.inclusion !== 'included' &&
    (line.inclusion !== 'optional' || line.selected === true));
}

/** The same consumption calculation underlies a quote, a commitment and its projections. */
export function bookingOptionCharges(option: Option, travelers: number, retained?: { quantity?: number }) {
  const quantity = option.priceBasis === 'person' ? retained?.quantity ?? travelers : option.priceBasis === 'total' ? 1 : null;
  const extras = bookingExtraLines(option);
  const deposit = bookingDepositLines(option);
  const base: ExpenseLine | null = option.price !== null && option.priceType !== 'unknown' && (!option.priceIssue || retained) && quantity !== null
    ? { label: option.name, unitPrice: option.price, quantity, priceType: option.priceType === 'estimate' ? 'estimate' : 'reference' }
    : null;
  return { amount: base ? expenseTotal([base, ...extras]) : null, base, quantity, extras, deposit };
}

export function partyFareCharges(lines: PartyFareLine[]): ReturnType<typeof bookingOptionCharges> {
  const amount = lines.reduce((sum, line) => sum + Math.round(line.unitPrice * 100) * line.quantity, 0) / 100;
  const quantity = lines.reduce((sum, line) => sum + line.quantity, 0);
  const basis = lines.map(line => `${line.label} ¥${line.unitPrice} × ${line.quantity}`).join(' + ');
  const base: ExpenseLine = { label: '同行人票价', unitPrice: amount, quantity: 1, priceType: 'reference', partyFare: lines, basis };
  return { amount, base, quantity, extras: [], deposit: [] };
}
