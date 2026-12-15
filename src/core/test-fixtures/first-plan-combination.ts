import { directionKey } from '../directions';
import { hotelQueryUrl } from '../hotel-quotes';
import { scheduleActivityRouteLegs } from '../route-timing';
import { bookingOptionSchema, type Place } from '../types';
import { ticketChoiceFixture } from './ticket-choice';
import { activity, date, transportChoiceFixture } from './transport-choice';

export function firstPlanCombinationFixture() {
  const { trip, now, saveCostAndRoutes } = transportChoiceFixture();
  const { trip: ticketTrip, next } = ticketChoiceFixture(now);
  const queriedAt = new Date(now).toISOString();
  const [ticket] = ticketTrip.plan.bookings;
  const [museum] = ticketTrip.plan.days[0].items;
  const oldWindow = ticket.options[0].evidence;
  ticket.options[0].evidence = oldWindow.replace('09:00–11:00', '13:30–16:00');
  ticketTrip.sources[0].content = ticketTrip.sources[0].content!.replace(oldWindow, ticket.options[0].evidence);
  museum.start = '14:30';
  museum.end = '15:30';

  const hotelId = 'meeting-hotel', hotelName = '会展商务酒店', sourceId = 'hotel-quote';
  const query = { propertyId: '12345', checkIn: date, checkOut: next, adults: 2, rooms: 1 };
  const url = hotelQueryUrl(query);
  const options = [130, 90].map((price, index) => {
    const name = index ? '经济双床房' : '商务大床房';
    const evidence = `${name} 每间每晚 ¥${price}，已含税费和服务费`;
    return bookingOptionSchema.parse({ name, price, priceType: 'page', priceBasis: 'room_night', priceScope: 'trip_quote', selected: index === 0,
      sourceIds: [sourceId], evidence, url, hotelQuote: { sourceId, adults: 2, rooms: 1, checkIn: date, checkOut: next,
        checkedAt: queriedAt, taxInclusive: true, taxQuote: evidence, cancellationQuote: '' } });
  });
  trip.sources.push(...ticketTrip.sources, { id: sourceId, url, title: hotelName, state: 'read', kind: 'web', queriedAt, excerpt: '',
    hotelContext: { requested: query, observed: query, matched: true }, content: `${hotelName}\n酒店地址：杭州市湖滨路23号\n入住时间：14:00后\n${options.map(option => option.evidence).join('\n')}` });
  trip.plan.bookings.push({ ...ticket, id: hotelId, title: hotelName, category: 'hotel', sourceIds: [sourceId], url, options }, ticket);
  Object.assign(trip.draft, { origin: '上海', destination: '杭州', endDate: next, roomCount: 1, budget: 345, mustVisit: '城市博物馆' });
  trip.plan.title = '杭州联合规划验收';
  trip.plan.summary = '从上海搭车到杭州，开会后安排参观和住宿。';
  trip.plan.stay = { area: '会展中心', reason: '住一晚', nights: 1, nightlyBudget: 130,
    segments: [{ checkIn: date, checkOut: next, city: '杭州', bookingId: hotelId, optionIndex: 0 }] };
  trip.plan.nightAssignments = [{ date, kind: 'hotel', city: '杭州', bookingId: hotelId, note: '' }];
  const hotelActivity = (title: string, start: string, end: string) => ({ ...activity(title, hotelName, start, end, 'hotel'), bookingId: hotelId, optionIndex: 0 });
  const checkIn = { ...hotelActivity('酒店入住', '18:00', '19:00'), cost: 130 };
  const checkOut = hotelActivity('酒店退房', '10:00', '10:10');
  trip.plan.days[0].items.push(museum, checkIn);
  trip.plan.days.push({ date: next, theme: '离店', city: '杭州', timeZone: 'Asia/Shanghai', items: [checkOut] });
  trip.plan.budget.push({ category: '住宿', amount: 130, note: '一间房' }, { category: '景区门票', amount: 160, items: [], note: '两人' });
  const places: Place[] = [[hotelName, '住宿服务;宾馆酒店'], ['城市博物馆', '风景名胜;博物馆']].map(([name, type], index) => ({
    id: name, name, city: '杭州市', adcode: '330102', type, latitude: 30, longitude: 119.04 + index / 100, address: name,
    provider: 'amap', coordinateSystem: 'gcj02',
  }));
  trip.sources[0].places!.push(...places);
  saveCostAndRoutes();
  const [first, last] = trip.plan.days;
  const moved = { ...trip, plan: { ...trip.plan, days: [{ ...first, items: first.items.filter(item => item !== museum) },
    { ...last, items: [checkOut, { ...museum, start: '13:00', end: '14:00' }] }] } };
  const routes = new Map<string, string>();
  for (const snapshot of [trip, moved]) for (const [index] of snapshot.plan.days.entries()) {
    for (const leg of scheduleActivityRouteLegs(snapshot, index, now)) {
      const query = leg.query;
      if (!query) continue;
      const key = directionKey(query);
      routes.set(`${query.from.name}→${query.to.name}`, key);
      trip.directions![key] ??= { mode: query.mode, status: 'ready', queriedAt, distance: 700, duration: 720, message: '',
        parts: [{ kind: 'walking', name: '测试接驳', path: [[query.from.longitude, query.from.latitude], [query.to.longitude, query.to.latitude]] }] };
    }
  }
  return { trip, now, date, next, routes };
}
