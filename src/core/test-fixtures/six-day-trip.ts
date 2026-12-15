import { BudgetController } from '../budget';
import { bookingPaymentKey, setBookingPayment } from '../booking-payments';
import { bookingRows } from '../booking-workbench';
import { demoTrip } from '../demo';
import { directionKey } from '../directions';
import { staySegmentKey } from '../lodging';
import { dayRouteStops, placeLookupKey, routeDirectionQuery } from '../route-map';
import { parseSavedTrip } from '../storage';
import { bookingOptionSchema, type Place, type SavedTrip, type Source, type TravelPlan } from '../types';
import { tripDates } from '../validation';

type Activity = TravelPlan['days'][number]['items'][number];
const activity = (category: Activity['category'], title: string, location: string, start: string, end: string, extras: Partial<Activity> = {}): Activity =>
  ({ category, title, location, start, end, description: title, transport: '步行', cost: 0, sourceIds: [], ...extras });

export function sixDayTrip() {
  const trip = demoTrip();
  const stamp = new Date().toISOString();
  trip.kind = 'ai';
  trip.plan.title = '六日行程验收 · 杭州与苏州';
  trip.draft = {
    ...trip.draft, origin: '上海', waypoints: ['杭州'], destination: '苏州', startDate: '2027-04-01', endDate: '2027-04-06',
    startTime: '08:00', endTime: '18:00', budget: 4000, budgetType: 'total', budgetHardLimit: true,
    includeTransport: true, travelers: 3, roomCount: 2, mustVisit: '', notes: '', description: '', transport: '步行',
  };
  const dates = tripDates(trip.draft);
  const meeting = { id: 'meeting', kind: 'event' as const, title: '年度会议', city: '杭州', location: '杭州国际会展中心', date: dates[1], startTime: '15:00', endTime: '17:00' };
  trip.draft.fixedCommitments = [meeting, { id: 'meeting-day', kind: 'no_sightseeing', date: dates[1] }];

  const hotel = (id: string, city: string, title: string, rooms: [string, number][]) => {
    const url = `https://hotels.ctrip.com/hotels/${id}.html`;
    const source: Source = {
      id: `page-${id}`, title, url, kind: 'web', state: 'read', queriedAt: stamp, excerpt: '',
      content: [title, `酒店地址：${city}${city === '杭州' ? '西湖区' : '姑苏区'}公园路20号`, ...rooms.map(([name, amount]) => `${name} 1张1.8米大床 可住2人 每晚${amount}元 预订`)].join('\n'),
    };
    const booking = {
      id: `hotel-${id}`, city, title, url, category: 'hotel' as const, priority: 'high' as const, strategy: '按两间房预留',
      when: '', channel: '携程', alternative: '', sourceIds: [source.id],
      options: rooms.map(([name, price], index) => bookingOptionSchema.parse({ name, price, priceBasis: 'room_night', priceType: 'estimate', url, sourceIds: [source.id], selected: index === 0 })),
    };
    return { booking, source };
  };
  const first = hotel('901', '杭州', '杭州会展酒店', [['园景大床房', 270]]);
  const second = hotel('902', '苏州', '苏州城景酒店', [['高级大床房', 310], ['舒适大床房', 290]]);
  const trainId = 'paid-night-train';
  const train = {
    ...trip.plan.bookings.find(booking => booking.category === 'transport')!,
    id: trainId, title: 'K372 苏州站至上海站夜车', options: [
      bookingOptionSchema.parse({ name: 'K372 硬卧', selected: true, price: 150, priceBasis: 'person', priceType: 'estimate', costId: 'night-train-cost' }),
    ],
  };
  const ticket = {
    ...trip.plan.bookings.find(booking => booking.category === 'ticket')!,
    id: 'foreign-ticket', title: '艺术馆入场票', sourceIds: ['foreign-source'],
    url: 'https://example.invalid/ticket', options: [
      bookingOptionSchema.parse({ name: '艺术馆入场票', selected: true, price: null, priceType: 'unknown', priceBasis: 'person',
        priceIssue: 'currency_unverified', sourceIds: ['foreign-source'], detail: '网页原价 MOP$80。' }),
    ],
  };
  trip.plan.bookings = [first.booking, second.booking, train, ticket];
  trip.bookedIds = [trainId];
  trip.sources = [first.source, second.source, { id: 'foreign-source', title: ticket.title, url: ticket.url, kind: 'web', state: 'read', queriedAt: stamp, excerpt: '艺术馆入场票 MOP$80', content: '艺术馆入场票 每人 MOP$80' }];
  trip.plan.stay = {
    area: '杭州与苏州', reason: '分别在两城住宿两晚，末晚乘夜车', nightlyBudget: null, nights: 4,
    segments: [
      { city: '杭州', bookingId: first.booking.id, optionIndex: 0, checkIn: dates[0], checkOut: dates[2] },
      { city: '苏州', bookingId: second.booking.id, optionIndex: 0, checkIn: dates[2], checkOut: dates[4] },
    ],
  };
  trip.plan.nightAssignments = dates.slice(0, -1).map((date, index) => ({
    date, kind: index < 4 ? 'hotel' : 'transport',
    city: index < 2 ? '杭州' : '苏州', bookingId: index < 2 ? first.booking.id : index < 4 ? second.booking.id : trainId, note: '',
  }));
  const stay = (booking: typeof first.booking) => activity('hotel', '入住酒店', booking.title, '20:00', '21:00', { bookingId: booking.id });
  const trainRide = (title: string, start: string, end: string) =>
    activity('transport', title, '苏州站→上海站', start, end, { transport: 'K372 硬卧', bookingId: trainId });
  trip.plan.days = [
    { date: dates[0], city: '杭州', theme: '抵达杭州', items: [activity('transport', '上海至杭州', '上海虹桥站→杭州东站', '08:00', '10:00', { transport: '高铁' }), stay(first.booking)] },
    { date: dates[1], city: '杭州', theme: '固定会议', items: [activity('rest', meeting.title, meeting.location, '15:00', '17:00'), stay(first.booking)] },
    { date: dates[2], city: '苏州', theme: '前往苏州', items: [activity('transport', '杭州至苏州', '杭州东站→苏州站', '10:00', '12:00', { transport: '高铁' }), stay(second.booking)] },
    { date: dates[3], city: '苏州', theme: '预约艺术馆', items: [activity('sight', '艺术馆参观', '苏州艺术馆', '14:00', '16:00', { bookingId: ticket.id, cost: null }), stay(second.booking)] },
    { date: dates[4], city: '苏州', theme: '乘夜车返程', items: [trainRide('K372 夜车出发', '22:00', '23:59')] },
    { date: dates[5], city: '上海', theme: '夜车抵达上海', items: [trainRide('K372 夜车续程抵达上海', '00:00', '06:00')] },
  ];
  trip.plan.budget = [{ category: '餐饮', amount: 500, note: '三人预计餐费' }, { category: '往返大交通', amount: 450, note: '夜车已订', items: [{ label: 'K372 硬卧', costId: 'night-train-cost', unitPrice: 150, quantity: 3 }] }];
  const budget = new BudgetController(trip.draft);
  budget.chooseLodging(trip.plan);
  budget.bindLodging(trip.plan);
  budget.normalizeCosts(trip.plan);
  budget.sync(trip.plan);

  trip.placeLookups = Object.fromEntries([meeting.location, first.booking.title].map((name, index) => {
    const place: Place = { id: name, name, longitude: 120.1 + index * .01, latitude: 30.2, city: '杭州', address: '', provider: 'amap', coordinateSystem: 'gcj02' };
    return [placeLookupKey(name), { checkedAt: stamp, selectedId: name, selection: 'manual', candidates: [place] }];
  }));
  const stops = dayRouteStops(trip, 1);
  if (stops.map(stop => stop.name).join('|') !== [first.booking.title, meeting.location, first.booking.title].join('|')) throw new Error('验收需要会议的两段已保存接驳');
  trip.directions = Object.fromEntries(stops.slice(1).map((to, index) => {
    const from = stops[index], commute = routeDirectionQuery(trip, from, to);
    if (!commute) throw new Error('验收路线尚未建立');
    return [directionKey(commute), {
      mode: commute!.mode, status: 'ready', queriedAt: stamp, duration: 900, distance: 1200, message: '',
      parts: [{ kind: 'walking', name: '会议已保存接驳路线', path: [from, to].map(({ place }) => [place!.longitude, place!.latitude]) }],
    }];
  })) as SavedTrip['directions'];
  return { trip: parseSavedTrip(trip), dates, first: first.booking, second: second.booking, trainId };
}

export function sixDayHotelSwitch() {
  const { trip: original, dates, second, trainId } = sixDayTrip();
  const train = bookingRows(original).find(row => row.booking?.id === trainId)!;
  const trip = setBookingPayment(original, bookingPaymentKey(train, original.draft)!, 45000, null);
  trip.plan.days.forEach(day => { day.timeZone = 'Asia/Shanghai'; });
  const title = '苏州石桥酒店', url = 'https://hotels.ctrip.com/hotels/903.html';
  const source = { ...trip.sources.find(source => source.id === second.sourceIds[0])!, id: 'page-903', title, url,
    content: `${title}\n酒店地址：苏州姑苏区公园路30号\n庭院大床房 1张1.8米大床 可住2人 每晚290元 预订` };
  const alternative = { ...second, id: 'hotel-903', title, url, sourceIds: [source.id], options: [
    { ...second.options[1], name: '庭院大床房', url, sourceIds: [source.id], selected: false },
  ] };
  trip.plan.bookings.push(alternative);
  trip.sources.push(source);
  for (const cached of Object.values(trip.directions || {})) cached.queriedAt = '2026-01-01T00:00:00.000Z';
  const segmentKey = staySegmentKey(trip.plan.stay.segments![1]);
  const intent = { bookingId: alternative.id, optionIndex: 0, segmentKey };
  const names = [title, '苏州站', '苏州艺术馆'];
  const places = names.map((name, index): Place => ({ id: name, name, longitude: 120.51 + index * .01, latitude: 31.32, city: '苏州市',
    address: '苏州姑苏区公园路30号', type: ['住宿服务;宾馆酒店', '交通设施服务;火车站', '科教文化服务;美术馆'][index], provider: 'amap', coordinateSystem: 'gcj02' }));
  return { trip, dates, second, title, segmentKey, intent, places };
}

