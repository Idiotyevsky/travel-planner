import { transportSelectionKey } from '../transport-schedule-solver';
import { flightChoiceFixture } from './flight-choice';
import { date } from './transport-choice';

export function connectingFlightFixture() {
  const { trip, now } = flightChoiceFixture();
  const booking = trip.plan.bookings[0], option = booking.options[1], service = option.transportService!;
  const from = service.departure, operator = service.operator!;
  const hubArrival = { date, station: '杭州萧山国际机场T3航站楼', time: '11:40' };
  const hubDeparture = { date, station: '杭州萧山国际机场T4航站楼', time: '13:10' };
  const final = { ...service.arrival, time: '14:05' };
  function leg(serviceId: string, departure: typeof from, arrival: typeof from) {
    return { serviceId, operator, departure, arrival, quote: `${departure.date} ${operator} ${serviceId} ${departure.station} ${departure.time} (UTC+08:00 Asia/Shanghai) → ${arrival.date} ${arrival.station} ${arrival.time} (UTC+08:00 Asia/Shanghai)` };
  }
  function setRoute(secondOrigin = hubDeparture, end = final) {
    const first = leg(service.serviceId, from, hubArrival);
    const second = leg('XZ707', secondOrigin, end);
    service.segments = [first, second];
    service.arrival = end;
    service.quote = `同一客票 联程 | ${first.quote} | ${second.quote} | 经济舱 每人 ¥220 已含税费和燃油附加费`;
    option.evidence = service.quote;
    trip.sources.find(source => source.id === service.sourceId)!.content = service.quote;
  }
  setRoute();
  const rule = { id: 'connecting-xz503', kind: 'web' as const, state: 'read' as const, queriedAt: new Date(now).toISOString(),
    url: 'https://air.example.test/transfer', title: '承运方联程行李及中转规则', excerpt: '',
    content: `${date} ${operator} XZ503 ${hubArrival.station} → ${operator} XZ707 ${hubDeparture.station} 同一客票 联程 最低中转时间 70 分钟，行李直挂` };
  trip.sources.push(rule);
  option.name = 'XZ503 / XZ707 经济舱';
  option.sourceIds.push(rule.id);
  booking.title = '上海至广州航班';
  trip.plan.title = '同一客票联程改选验收';
  trip.plan.summary = '从上海到广州并参加会议。';
  const meeting = trip.plan.days[0].items[2];
  Object.assign(meeting, { start: '15:30', end: '16:00' });
  Object.assign(trip.draft.fixedCommitments![0], { startTime: meeting.start, endTime: meeting.end });
  return { trip, now, option, service, rule, setRoute, selection: { bookingId: booking.id, serviceKey: transportSelectionKey(service) } };
}
