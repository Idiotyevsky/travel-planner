import { directionKey } from '../directions';
import { reconcileBookingCosts } from '../booking-ledger';
import { transportConnectionQueries, transportSelectionKey } from '../transport-schedule-solver';
import type { Place } from '../types';
import { activity, date, transportChoiceFixture } from './transport-choice';

export function flightChoiceFixture(crossTerminal = false) {
  const fixture = transportChoiceFixture(), { trip, now } = fixture;
  const [booking] = trip.plan.bookings;
  const queriedAt = new Date(now).toISOString(), operator = '星舟航空';
  const from = '上海虹桥国际机场T2航站楼', to = '广州白云国际机场T1航站楼';
  const otherFrom = '上海浦东国际机场T1航站楼', otherTo = '广州白云国际机场T2航站楼';
  const station = (name: string, id: string, longitude: number, city: string, adcode: string): Place => ({
    id, name, longitude, latitude: 30, city, adcode, type: '交通设施服务;机场', address: name, provider: 'amap', coordinateSystem: 'gcj02',
  });
  const origin = station(from, 'origin-terminal', 121, '上海市', '310112');
  const destination = station(to, 'arrival-terminal', 113, '广州市', '440111');
  const gather = { ...station('会合广场', 'gather', 121.01, '上海市', '310112'), type: '商务住宅' };
  const meeting = { ...station('会展中心', 'meeting', 113.01, '广州市', '440105'), type: '商务住宅' };
  const stations = [station(otherFrom, 'new-origin-terminal', 121.02, '上海市', '310115'), station(otherTo, 'new-arrival-terminal', 113.02, '广州市', '440111')];
  const targetOrigin = crossTerminal ? stations[0] : origin;
  const targetArrival = crossTerminal ? stations[1] : destination;
  trip.sources = [{ ...trip.sources[0], title: '已读航站楼位置', places: [origin, destination, gather, meeting] }];
  booking.title = '上海至广州直飞';
  booking.sourceIds = [];
  booking.options = booking.options.map((option, index) => {
    const sourceId = `flight-${index}`, ruleId = `flight-procedure-${index}`, url = `https://air.example.test/flight/${index}`;
    const serviceId = index ? 'XZ503' : 'XZ501';
    const departure = { date, time: index ? '10:40' : '11:00', station: index ? targetOrigin.name : from };
    const arrival = { date, time: index ? '13:00' : '13:30', station: index ? targetArrival.name : to };
    const price = index ? 220 : 300;
    const quote = `${date} ${operator} ${serviceId} ${departure.station} ${departure.time} → ${arrival.station} ${arrival.time} 经济舱 ¥${price} 已含税费和燃油附加费`;
    const rules = `${date} ${operator} ${serviceId} ${departure.station} 建议起飞前 90 分钟到达航站楼；起飞前 45 分钟截止柜台值机；起飞前 15 分钟关闭登机口。`;
    trip.sources.push({ id: sourceId, title: '航班与含税报价', queriedAt, kind: 'web', state: 'read', url, excerpt: '', content: quote },
      { id: ruleId, title: '柜台和登机规则', queriedAt, kind: 'web', state: 'read', url: `${url}/rules`, excerpt: '', content: rules });
    booking.sourceIds.push(sourceId, ruleId);
    return { ...option, costId: undefined, name: `${serviceId} 经济舱`, price, selected: index === 0, url, evidence: quote, sourceIds: [sourceId, ruleId],
      transportService: { mode: 'air', operator, serviceId, fareClass: '经济舱', departure, arrival, sourceId, quote } };
  });
  Object.assign(trip.draft, { origin: '上海', destination: '广州', budget: 490,
    fixedCommitments: [{ kind: 'event', id: 'flight-meeting', date, title: '固定会议', city: '广州', location: '会展中心', startTime: '14:45', endTime: '15:30' }] });
  trip.plan.title = crossTerminal ? '航班换航站楼验收' : '航班改选验收';
  trip.plan.summary = '上午从上海直飞广州，下午赴会。';
  trip.plan.days[0] = { date, city: '广州', timeZone: 'Asia/Shanghai', theme: '跨城会议', items: [
    activity('集合', gather.name, '08:00', '08:25'),
    { ...activity('乘XZ501航班', `${from}→${to}`, '09:50', '14:00', 'transport'), transport: '航班', transportMode: 'air', bookingId: booking.id, optionIndex: 0 },
    activity('固定会议', meeting.name, '14:45', '15:30'),
  ] };
  trip.plan.budget[0] = { ...trip.plan.budget[0], amount: 600, items: [] };
  fixture.saveCostAndRoutes();
  const saveTargetRoutes = () => {
    const candidates = trip.sources[0].places!;
    for (const terminal of [targetOrigin, targetArrival]) if (!candidates.includes(terminal)) candidates.push(terminal);
    for (const [from, to, minutes] of [[gather, targetOrigin, 30], [targetArrival, meeting, 25]] as const) {
      const query = { from, to, mode: 'walking' as const, city: from.city!, cityd: to.city! };
      trip.directions![directionKey(query)] = { mode: query.mode, status: 'ready', queriedAt, distance: 1200, duration: minutes * 60, message: '',
        parts: [{ kind: 'walking', name: '已查接驳', path: [[from.longitude, from.latitude], [to.longitude, to.latitude]] }] };
    }
  };
  if (!crossTerminal) saveTargetRoutes();
  return { trip, now, stations, saveTargetRoutes, selection: { bookingId: booking.id, serviceKey: transportSelectionKey(booking.options[1].transportService!) } };
}

export function zonedFlightFixture(overnight = true) {
  const { trip, now } = flightChoiceFixture();
  const booking = trip.plan.bookings[0], day = trip.plan.days[0];
  const [gather, flight, meeting] = day.items;
  const arrivalDate = overnight ? '2026-12-09' : date;
  const destination = '东京羽田国际机场T3航站楼';
  trip.sources[0].places!.filter(place => place.city === '广州市').forEach(place => {
    if (place.name.includes('机场')) place.name = place.address = destination;
    place.city = '东京';
    delete place.adcode;
  });
  for (const [i, option] of booking.options.entries()) {
    const service = option.transportService!;
    service.departure.time = overnight ? ['22:20', '22:05'][i] : ['11:00', '10:40'][i];
    service.arrival = { station: destination, date: arrivalDate, time: (overnight ? ['02:15', '01:55'] : ['15:00', '14:30'])[i] };
    const { departure, arrival, operator, serviceId } = service;
    const row = `${date} ${operator} ${serviceId} ${departure.station} ${departure.time} (UTC+08:00 Asia/Shanghai) → ${arrivalDate} ${arrival.station} ${arrival.time} (UTC+09:00 Asia/Tokyo) 经济舱 ¥${option.price} 已含税费和燃油附加费`;
    service.quote = option.evidence = row;
    trip.sources.find(source => source.id === service.sourceId)!.content = row;
  }
  booking.title = '上海至东京直飞';
  trip.plan.title = overnight ? '跨时区夜航改选验收' : '跨时区当日航班改选验收';
  trip.plan.summary = '从上海直飞东京并参加会议。';
  trip.draft.destination = '东京';
  trip.draft.endDate = arrivalDate;
  trip.draft.fixedCommitments = [{ kind: 'event', id: 'flight-meeting', date: arrivalDate, title: meeting.title, location: meeting.location,
    city: '东京', startTime: overnight ? '04:00' : '16:45', endTime: overnight ? '04:30' : '17:00' }];
  const commitment = trip.draft.fixedCommitments[0];
  if (commitment.kind === 'event') Object.assign(meeting, { start: commitment.startTime, end: commitment.endTime });
  const { departure } = booking.options[0].transportService!;
  if (overnight) {
    Object.assign(gather, { start: '19:30', end: '19:50' });
    Object.assign(flight, { start: '20:50', end: '23:59', location: departure.station });
    day.city = '上海';
    day.items = [gather, flight];
    trip.plan.days.push({ date: arrivalDate, city: '东京', timeZone: 'Asia/Tokyo', theme: '落地与会议',
      items: [{ ...flight, start: '00:00', end: '02:45', location: destination }, meeting] });
    trip.plan.nightAssignments = [{ date, kind: 'transport', city: '在途', bookingId: booking.id, note: '' }];
  } else {
    Object.assign(flight, { start: '09:30', end: '15:30', location: `${departure.station}→${destination}` });
    day.city = '东京';
    delete day.timeZone;
  }
  reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  trip.directions = Object.fromEntries(transportConnectionQueries(trip, now).map(query => [directionKey(query), {
    mode: query.mode, status: 'ready', queriedAt: new Date(now).toISOString(), duration: 30 * 60, distance: 1000, message: '',
    parts: [{ kind: 'walking', name: '机场接驳资料', path: [[query.from.longitude, query.from.latitude], [query.to.longitude, query.to.latitude]] }],
  }]));
  return { trip, now, selection: { bookingId: booking.id, serviceKey: transportSelectionKey(booking.options[1].transportService!) } };
}
