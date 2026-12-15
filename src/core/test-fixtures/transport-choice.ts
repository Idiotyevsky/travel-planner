import { reconcileBookingCosts } from '../booking-ledger';
import { demoTrip } from '../demo';
import { directionKey } from '../directions';
import { transportConnectionQueries, transportSelectionKey } from '../transport-schedule-solver';
import { bookingOptionSchema, type Place, type TravelPlan } from '../types';

type Activity = TravelPlan['days'][number]['items'][number];
export const date = '2026-12-08';
export const activity = (title: string, location: string, start: string, end: string, category: Activity['category'] = 'rest'): Activity =>
  ({ title, location, start, end, category, cost: 0, description: '', sourceIds: [], transport: '步行' });

export function transportChoiceFixture() {
  const trip = demoTrip(), now = Date.now(), queriedAt = new Date(now).toISOString();
  trip.kind = 'ai';
  trip.draft = { ...trip.draft, startDate: date, endDate: date, startTime: '07:00', endTime: '19:00', travelers: 2,
    budgetType: 'total', budget: 180, budgetHardLimit: true, includeTransport: true, description: '', notes: '', transport: '步行',
    fixedCommitments: [{ kind: 'event', id: 'conference', date, title: '固定会议', city: '杭州', location: '会展中心', startTime: '10:50', endTime: '11:30' }] };
  trip.plan.summary = '当天跨城参加会议。';
  trip.plan.tips = [];
  trip.plan.nightAssignments = [];
  trip.plan.stay = { area: '', reason: '', nightlyBudget: null, nights: 0 };
  const places = [['上海虹桥站', '上海市', '310112'], ['会合广场', '上海市', '310112'],
    ['杭州东站', '杭州市', '330102'], ['会展中心', '杭州市', '330102']].map(([name, city, adcode], index): Place =>
    ({ id: name, name, city, adcode, type: index % 2 ? '商务住宅' : '交通设施服务;火车站', latitude: 30, longitude: 119 + index / 100,
      address: name, provider: 'amap', coordinateSystem: 'gcj02' }));
  trip.sources = [{ id: 'map', kind: 'map', state: 'read', title: '已核对的站点', excerpt: '', url: 'https://www.amap.com/', queriedAt, places }];
  const addLeg = (bookingId: string, entries: [string, number, string, string][], from: string, to: string) => {
    const options = entries.map(([train, price, departure, arrival], index) => {
      const sourceId = `${bookingId}-S${index}`, name = `${train} 二等座`, url = `https://rail.example.test/${train}`;
      const quote = `${date} ${train} ${from} ${departure} → ${to} ${arrival} 二等座 ¥${price}`;
      trip.sources.push({ id: sourceId, title: `高铁${train}`, queriedAt, kind: 'web', state: 'read', url, excerpt: '', content: quote });
      return bookingOptionSchema.parse({ name, url, sourceIds: [sourceId], price, priceType: 'page', priceBasis: 'person', evidence: quote, selected: index === 0,
        transportService: { mode: 'rail', serviceId: train, fareClass: '二等座', departure: { date, time: departure, station: from },
          arrival: { date, time: arrival, station: to }, quote, sourceId } });
    });
    trip.plan.bookings.push({ id: bookingId, title: `${from}至${to}高铁`, category: 'transport', priority: 'high', strategy: '乘车前查看余票。',
      when: '', channel: '', alternative: '', url: '', sourceIds: options.flatMap(option => option.sourceIds), options });
  };
  trip.plan.bookings = [];
  addLeg('outbound', [['G101', 100, '09:15', '10:25'], ['G103', 60, '09:10', '09:50']], '上海虹桥站', '杭州东站');
  const first = { ...activity('乘G101列车', '上海虹桥站→杭州东站', '09:00', '10:30', 'transport'), transport: '列车', bookingId: 'outbound', optionIndex: 0 };
  trip.plan.days = [{ date, city: '杭州', timeZone: 'Asia/Shanghai', theme: '跨城会议', items: [
    activity('集合', '会合广场', '08:00', '08:25'), first, activity('固定会议', '会展中心', '10:50', '11:30'),
  ] }];
  trip.plan.budget = [{ category: '往返大交通', amount: 0, items: [], note: '' }, { category: '餐饮', amount: 30, note: '当天餐饮' }];
  const saveCosts = () => reconcileBookingCosts(trip.plan, trip.sources, trip.draft);
  const saveRoutes = () => {
    trip.directions = Object.fromEntries(transportConnectionQueries(trip, now).map(query => [directionKey(query), {
      mode: query.mode, status: 'ready', queriedAt, distance: 2000, duration: 1800, message: '',
      parts: [{ kind: 'walking', name: '已保存的步行路线', path: [[query.from.longitude, query.from.latitude], [query.to.longitude, query.to.latitude]] }],
    }]));
  };
  saveCosts();
  saveRoutes();
  return { trip, now, addLeg, saveCostAndRoutes: () => { saveCosts(); saveRoutes(); } };
}

export function crossStationFixture() {
  const fixture = transportChoiceFixture(), { trip } = fixture;
  const stations: Place[] = [
    { id: 'shanghai-south', name: '上海南站', city: '上海市', adcode: '310104', longitude: 119.04, latitude: 30 },
    { id: 'hangzhou-west', name: '杭州西站', city: '杭州市', adcode: '330110', longitude: 119.05, latitude: 30 },
  ].map(station => ({ ...station, type: '交通设施服务;火车站', address: station.name, provider: 'amap', coordinateSystem: 'gcj02' }));
  const booking = trip.plan.bookings[0], target = booking.options[1], service = target.transportService!;
  service.departure = { ...service.departure, station: stations[0].name, time: '09:25' };
  service.arrival = { ...service.arrival, station: stations[1].name, time: '10:05' };
  target.evidence = service.quote = `${date} ${service.serviceId} ${service.departure.station} ${service.departure.time} → ${service.arrival.station} ${service.arrival.time} 二等座 ¥60`;
  trip.sources.find(source => source.id === service.sourceId)!.content = service.quote;
  return { ...fixture, stations, selection: { bookingId: booking.id, serviceKey: transportSelectionKey(service) } };
}

