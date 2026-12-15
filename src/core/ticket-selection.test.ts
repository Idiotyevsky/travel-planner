import { describe, expect, it } from 'vitest';
import { ticketAdmissionChecks, ticketSessionOffers, ticketSessionOptionKey } from './booking-fares';
import { parseSavedTrip } from './storage';
import { assertTicketSelectionReview, buildTicketSelectionProposal } from './ticket-selection';
import { ticketChoiceFixture } from './test-fixtures/ticket-choice';
import { directionKey } from './directions';
import { placeLookupKey } from './route-map';
import type { Place } from './types';

describe('从已查证的景区场次局部改选', () => {
  it('同一票种跨日采用时更新原来的费用行，保留其他日期与固定会议', () => {
    const { trip, next, last, now } = ticketChoiceFixture();
    const booking = trip.plan.bookings[0], original = structuredClone(trip);
    const offers = ticketSessionOffers(trip, booking, 0, now);
    expect(offers.map(item => item.observation.amount)).toEqual([80, 50]);
    const admission = offers.find(item => item.admission.date === next)!.admission;
    const request = { bookingId: booking.id, optionKey: ticketSessionOptionKey(booking.options[0]), admission };
    const result = buildTicketSelectionProposal(trip, request, now);
    expect(result.plan.days[0].items.map(item => item.title)).toEqual(['自由休息']);
    expect(result.plan.days[1].items[0]).toEqual(original.plan.days[1].items[0]);
    expect(result.plan.days[1].items[1]).toMatchObject({ start: '13:00', end: '14:00', optionIndex: 0, cost: 100, ticketAdmission: admission });
    expect(result.plan.days.find(day => day.date === last)).toEqual(original.plan.days[2]);
    expect(result.plan.bookings[0].options[0]).toMatchObject({ price: 50, selected: true });
    expect(result.plan.budget[0]).toMatchObject({ amount: 100, items: [expect.objectContaining({ unitPrice: 50, quantity: 2 })] });
    expect(result.plan.budget[1]).toEqual(original.plan.budget[1]);
    expect(trip).toEqual(original);
    expect(() => assertTicketSelectionReview(trip, result, request)).not.toThrow();
    expect(parseSavedTrip(result).checks.some(check => check.code?.startsWith('ticket_session_'))).toBe(false);
  });

  it('同日换成另一票种时只记一次新票价，后续把活动移出窗口会报冲突', () => {
    const { trip, now } = ticketChoiceFixture(), booking = trip.plan.bookings[0];
    const [{ admission }] = ticketSessionOffers(trip, booking, 1, now);
    const result = buildTicketSelectionProposal(trip, { bookingId: booking.id, optionKey: ticketSessionOptionKey(booking.options[1]), admission }, now);
    expect(result.plan.days[0].items[0]).toMatchObject({ start: '14:00', end: '15:00', optionIndex: 1, cost: 110 });
    expect(result.plan.bookings[0].options.map(option => option.selected)).toEqual([false, true]);
    expect(result.plan.budget[0].items).toHaveLength(1);
    result.plan.days[0].items[0].end = '16:30';
    expect(ticketAdmissionChecks(result, now)).toMatchObject([{ code: 'ticket_session_conflict', severity: 'error' }]);
  });

  it('已测接驳占用可用时段时保留游览时长，并拒绝完全赶不上的场次', () => {
    const { trip, now } = ticketChoiceFixture(), booking = trip.plan.bookings[0];
    const day = trip.plan.days[0], arrival = { ...day.items[1], title: '到达文化广场', location: '文化广场', category: 'sight' as const, start: '13:15', end: '13:55' };
    day.items.splice(1, 1, arrival);
    const [from, to] = ['文化广场', '城市博物馆'].map((name, index): Place => ({
      id: name, name, city: '杭州', longitude: 119 + index / 100, latitude: 30, address: name, provider: 'amap', coordinateSystem: 'gcj02',
    }));
    const queriedAt = new Date(now).toISOString();
    trip.placeLookups = Object.fromEntries([from, to].map(place => [placeLookupKey(place.name), {
      checkedAt: queriedAt, selectedId: place.id, selection: 'manual', candidates: [place],
    }]));
    const key = directionKey({ from, to, mode: 'walking', city: '杭州', cityd: '杭州' });
    trip.directions = { [key]: { mode: 'walking', status: 'ready', queriedAt, distance: 600, duration: 1200, message: '',
      parts: [{ kind: 'walking', name: '测试路线', path: [[119, 30], [119.01, 30]] }] } };
    const [{ admission }] = ticketSessionOffers(trip, booking, 1, now);
    const edit = { bookingId: booking.id, optionKey: ticketSessionOptionKey(booking.options[1]), admission };
    const result = buildTicketSelectionProposal(trip, edit, now);
    expect(result.plan.days[0].items.find(item => item.bookingId === booking.id)).toMatchObject({ start: '14:15', end: '15:15' });
    expect(result.plan.days[0].items[0]).toEqual(arrival);
    trip.directions[key].duration = 7200;
    expect(() => buildTicketSelectionProposal(trip, edit, now)).toThrow('实际路线约需120分钟');
  });

  it('不把放票时间、过期来源或相冲突的报价当作入场时段', () => {
    const { trip, now } = ticketChoiceFixture(), booking = trip.plan.bookings[0];
    const source = trip.sources[0];
    source.content = source.content!.replace('入场时段', '放票时间').replace('参观时段', '更新时间');
    expect(ticketSessionOffers(trip, booking, 0, now)).toEqual([]);
    const fresh = ticketChoiceFixture(now).trip;
    const current = fresh.sources[0];
    fresh.sources.push({ ...current, id: 'conflict', url: 'https://ticket.example.test/revised', content: current.content!.replace('¥50', '¥70') });
    const freshBooking = fresh.plan.bookings[0];
    freshBooking.sourceIds.push('conflict');
    expect(ticketSessionOffers(fresh, freshBooking, 0, now).map(item => item.observation.amount)).toEqual([80]);
    expect(ticketSessionOffers(fresh, freshBooking, 0, now + 3 * 3600000)).toEqual([]);
  });

  it('阻止已订项目、不同城市的日期和超过预算上限的改选', () => {
    const { trip, now, next } = ticketChoiceFixture(), booking = trip.plan.bookings[0];
    const admission = ticketSessionOffers(trip, booking, 0, now).find(item => item.admission.date === next)!.admission;
    const edit = { bookingId: booking.id, optionKey: ticketSessionOptionKey(booking.options[0]), admission };
    expect(() => buildTicketSelectionProposal({ ...trip, bookedIds: [booking.id] }, edit, now)).toThrow('已有预订');
    const wrong = structuredClone(trip);
    wrong.plan.days[1].city = '苏州';
    expect(() => buildTicketSelectionProposal(wrong, edit, now)).toThrow('同一城市');
    const capped = { ...trip, draft: { ...trip.draft, budget: 100 } };
    expect(() => buildTicketSelectionProposal(capped, edit, now)).toThrow('预算硬上限');
  });

  it('同一天同一票种的预约条件互相矛盾时保留原安排', () => {
    const { trip, now, next } = ticketChoiceFixture(), booking = trip.plan.bookings[0];
    const admission = ticketSessionOffers(trip, booking, 0, now).find(item => item.admission.date === next)!.admission;
    const source = trip.sources[0];
    booking.ruleObservations = ['需提前预约', '无需提前预约'].map((text, index) => {
      const quote = `成人常规票 使用日期 ${next} ${text}`, sourceId = `rule-${index}`;
      trip.sources.push({ ...source, id: sourceId, content: quote });
      return { bookingId: booking.id, optionIndex: 0, kind: 'conditions', sourceId, quote, checkedAt: source.queriedAt };
    });
    const edit = { bookingId: booking.id, optionKey: ticketSessionOptionKey(booking.options[0]), admission };
    expect(() => buildTicketSelectionProposal(trip, edit, now)).toThrow('预约或使用条件存在冲突');
  });
});
