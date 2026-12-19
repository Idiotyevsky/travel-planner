import type { SavedTrip, TravelPlan } from './types';
import { lodgingOptionTotal, segmentChoice, staySegmentKey } from './lodging';
import { selectedHotel, hotelCtripUrl } from './hotels';
import { bookingCostProjection } from './booking-ledger';

export type BookingRow = { key: string; category: 'hotel' | 'ticket' | 'transport'; title: string; dates: string[]; choice: string; amount: number | null; booked: boolean; booking?: TravelPlan['bookings'][number]; stays?: { date: string; choice: string; amount: number | null; url?: string; option: TravelPlan['bookings'][number]['options'][number] }[]; option?: TravelPlan['bookings'][number]['options'][number] };
// Free admission may still need a timed reservation. Keep any paid or
// unconfirmed option visible and never clear an existing booking.
export function walkInOnly(booking: TravelPlan['bookings'][number]) {
  if (booking.category !== 'ticket' || !booking.options.length) return false;
  const text = [booking.title, booking.strategy, booking.when, ...booking.options.flatMap(o => [o.detail, o.conditions])].join(' ');
  const hasNoReservation = /(?:无需|不用|不必|免)(?:提前)?预约/.test(text);
  const conflict = /(?:必须|须|需要|需|建议|限时|实名|提前|分时)(?:提前|实名|分时)?预约/.test(text.replace(/(?:无需|不用|不必|免)(?:提前)?预约/g, ''));
  return hasNoReservation && !conflict && booking.options.every(o => o.price === 0 && !/付费|另购|另付/.test(o.conditions));
}

export function bookingRows(trip: SavedTrip): BookingRow[] {
  const rows: BookingRow[] = trip.plan.bookings.filter(b => b.category !== 'hotel').map(b => {
    const chosen = b.options.filter(o => o.selected), option = chosen.length === 1 ? chosen[0] : b.options.length === 1 ? b.options[0] : undefined;
    const cost = option && bookingCostProjection(trip, b, option);
    return { key: b.id, category: b.category as 'ticket' | 'transport', title: b.title, dates: trip.plan.days.filter(d => d.items.some(i => i.bookingId === b.id)).map(d => d.date), choice: option ? `${option.name}${option.priceBasis === 'person' && cost?.quantity ? ` · ${cost.quantity} 人` : ''}` : '尚未确定选项', amount: cost?.amount ?? null, booked: trip.bookedIds.includes(b.id), booking: b, option };
  });
  const addHotel = (booking: BookingRow['booking'], option: BookingRow['option'], date: string, amount: number | null, key: string, nights?: number, segmentKey?: string) => {
    const quantity = nights === undefined ? '' : ` · ${option?.priceBasis === 'bed_night' ? `${trip.draft.travelers} 床` : `${trip.draft.roomCount ?? Math.ceil(trip.draft.travelers / 2)} 间`} × ${nights} 晚`;
    const stay = booking && option ? { date, choice: option.name + quantity, amount, option, url: hotelCtripUrl({ key, booking, option, optionIndex: booking.options.indexOf(option), total: amount, segmentKey }, trip) } : undefined;
    const existing = booking && rows.find(row => row.category === 'hotel' && row.booking?.id === booking.id);
    if (existing) { existing.dates.push(date); if (stay) existing.stays?.push(stay); existing.amount = existing.amount === null || amount === null ? null : existing.amount + amount; existing.choice = `${existing.dates.length} 段住宿 · 查看房型`; return; }
    rows.push({ key, category: 'hotel', title: booking?.title || '住宿尚未选择', dates: date ? [date] : [], choice: option ? option.name + quantity : '先选择酒店与房型', stays: stay ? [stay] : [], amount, booked: !!booking && trip.bookedIds.includes(booking.id), booking, option });
  };
  if (trip.plan.stay.segments?.length) {
    for (const [index, segment] of trip.plan.stay.segments.entries()) {
      const choice = segmentChoice(trip.plan, segment, trip.draft);
      const nights = Math.max(0, Math.round((Date.parse(segment.checkOut) - Date.parse(segment.checkIn)) / 86400000));
      addHotel(choice?.booking, choice?.option, `${segment.checkIn}—${segment.checkOut}`, choice ? lodgingOptionTotal(choice.option, trip.draft, nights) : null, choice?.booking.id || `unselected:${index}`, nights, staySegmentKey(segment));
    }
  } else {
    const selected = selectedHotel(trip);
    if (selected) addHotel(selected.booking, selected.option, '', selected.total, selected.booking.id, selected.nights);
    else if ((trip.plan.stay.nights ?? 0) > 0 || trip.plan.bookings.some(b => b.category === 'hotel')) addHotel(undefined, undefined, '', null, 'unselected');
  }
  // An already-recorded reservation must not disappear after changing the plan.
  for (const booking of trip.plan.bookings.filter(b => b.category === 'hotel' && trip.bookedIds.includes(b.id))) {
    if (!rows.some(r => r.booking?.id === booking.id)) rows.push({ key: booking.id, category: 'hotel', title: booking.title, dates: [], choice: '已记录预订，未纳入当前住宿', amount: null, booked: true, booking });
  }
  return rows.map(row => ({ ...row, amount: row.amount === null ? null : Math.round(row.amount * 100) / 100 }));
}
