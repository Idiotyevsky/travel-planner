import { describe, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { hotelQueryUrl, verifiedHotelAssurance } from './hotel-quotes';
import { solveHotelSchedule } from './hotel-schedule-solver';
import { prepareTripMap } from './map-plan';
import { tripBudgetOverview } from './trip-budget';
import { bookingOptionSchema, type Place, type SavedTrip, type Settings, type TravelPlan } from './types';
import { dayRouteStops, placeLookupKey, routeDirectionQuery } from './route-map';
import { directionKey } from './directions';
import { hotelCandidates } from './hotels';
import { hotelReadiness } from './hotel-readiness';
import { staySegmentKey } from './lodging';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
type Activity = TravelPlan['days'][number]['items'][number];

function fixture() {
  const trip = demoTrip(), now = Date.now(), observed = new Date(now).toISOString();
  const dates = ['2026-11-20', '2026-11-21', '2026-11-22'];
  const cities = ['杭州', '绍兴'], names = ['江岸酒店', '临桥酒店'];
  trip.kind = 'ai';
  trip.draft = { ...trip.draft, origin: '杭州', destination: '绍兴', waypoints: [], startDate: dates[0], endDate: dates[2], travelers: 2, roomCount: 1, budget: 430, budgetType: 'total', budgetHardLimit: true, mustVisit: '' };
  const booked = { ...trip.plan.bookings[0], id: 'train', title: '已订返程铁路', options: [] };
  trip.bookedIds = [booked.id];
  trip.plan.bookings = [booked];
  trip.plan.budget = [{ category: '住宿', amount: 440, note: '各住一晚' }, { category: '往返大交通', amount: 30, note: '已购' }];
  const segments = cities.map((city, index) => ({ checkIn: dates[index], checkOut: dates[index + 1], city, bookingId: `hotel-${index}`, optionIndex: 0 }));
  trip.plan.stay = { area: '两段住宿', reason: '原候选', nightlyBudget: 220, nights: 2, segments };
  trip.plan.nightAssignments = segments.map(segment => ({ date: segment.checkIn, city: segment.city, kind: 'hotel', bookingId: segment.bookingId, note: '' }));
  const item = (title: string, location: string, start: string, end: string, category: Activity['category'], bookingId?: string): Activity => ({ title, location, start, end, category, bookingId, sourceIds: [], cost: 0, transport: '步行', description: '' });
  trip.plan.days = [
    { date: dates[0], city: cities[0], theme: '休息', items: [{ ...item(`住宿 · ${names[0]}`, names[0], '18:00', '20:00', 'hotel', 'hotel-0'), cost: 220 }] },
    { date: dates[1], city: cities[1], theme: '会议', items: [item('固定会议', '会展中心', '15:00', '17:00', 'rest'), { ...item(`住宿 · ${names[1]}`, names[1], '18:00', '20:00', 'hotel', 'hotel-1'), cost: 220 }] },
    { date: dates[2], theme: '返程', items: [{ ...item('已订返程铁路', '绍兴站→杭州站', '10:00', '11:00', 'transport', 'train'), transport: '铁路', cost: 30 }] },
  ];
  trip.draft.fixedCommitments = [{ id: 'meeting', kind: 'event', date: dates[1], city: cities[1], title: '固定会议', location: '会展中心', startTime: '15:00', endTime: '17:00' }];
  const addHotel = (index: number, id = `hotel-${index}`, title = names[index], city = cities[index], prices = [220, 195]) => {
    const propertyId = `${12340 + trip.plan.bookings.length}`, sourceId = `S${propertyId}`;
    const query = { propertyId, checkIn: dates[index], checkOut: dates[index + 1], adults: 2, rooms: 1 };
    const url = hotelQueryUrl(query);
    const options = prices.map((price, offset) => {
      const room = offset === 0 ? '商务大床房' : '经济双床房';
      const quote = `${room} 每间每晚 ¥${price}，已含税费和服务费`;
      return bookingOptionSchema.parse({ name: room, price, priceType: 'page', priceBasis: 'room_night', priceScope: 'trip_quote', selected: id === `hotel-${index}` && offset === 0, sourceIds: [sourceId], evidence: quote, url,
        hotelQuote: { sourceId, adults: query.adults, rooms: query.rooms, checkIn: query.checkIn, checkOut: query.checkOut, checkedAt: observed, taxInclusive: true, taxQuote: quote, cancellationQuote: '' } });
    });
    trip.plan.bookings.push({ ...booked, id, city, title, category: 'hotel', url, sourceIds: [sourceId], options });
    trip.sources.push({ id: sourceId, url, title, state: 'read', kind: 'web', queriedAt: observed, excerpt: '', hotelContext: { requested: query, observed: query, matched: true }, content: `${title}\n酒店地址：${city}市湖滨路23号\n入住时间：14:00后\n${options.map(option => option.evidence).join('\n')}` });
  };
  addHotel(0); addHotel(1);
  return { trip, now, addHotel };
}

describe('联合住宿选择', () => {
  it('比较两段后来找到唯一可行组合，保留已订铁路、会议及日期范围', () => {
    const { trip, now } = fixture(), original = structuredClone(trip);
    expect(tripBudgetOverview(trip)).toMatchObject({ amount: 470, ceiling: 430, gap: 40 });
    for (const segment of trip.plan.stay.segments!) {
      const candidate = hotelCandidates(trip, staySegmentKey(segment)).find(candidate => candidate.optionIndex === 1)!;
      expect(hotelReadiness(trip, candidate)).toMatchObject({ adoptable: true, gaps: [] });
      expect(verifiedHotelAssurance(candidate.booking, candidate.option, trip.sources, trip.draft, [{ ...segment, nights: 1 }], now)).toBe(true);
    }
    const result = solveHotelSchedule(trip, now);
    expect(result).toMatchObject({ status: 'chosen', examined: 3 });
    expect(result.trip.plan.stay.segments?.map(segment => segment.optionIndex)).toEqual([1, 1]);
    expect(result.reason).toContain('¥470 调整为 ¥420');
    expect(tripBudgetOverview(result.trip)).toMatchObject({ amount: 420, gap: -10 });
    expect(result.trip.plan.nightAssignments).toEqual(original.plan.nightAssignments);
    expect(result.trip.plan.days[1].items[0]).toEqual(original.plan.days[1].items[0]);
    expect(result.trip.plan.days[2]).toEqual(original.plan.days[2]);
    expect(result.trip.bookedIds).toEqual(original.bookedIds);
    expect(result.trip.localChange).toBeUndefined();
    expect(solveHotelSchedule(structuredClone(trip), now)).toEqual(result);
    expect(trip).toEqual(original);
    expect(request).not.toHaveBeenCalled();
  });

  it('保留估算、旧报价、明确用户约束及不够可核查的选择', () => {
    const { trip, now } = fixture();
    const declining = (change: (copy: SavedTrip) => void, evaluationTime = now) => {
      const copy = structuredClone(trip); change(copy);
      const original = structuredClone(copy), result = solveHotelSchedule(copy, evaluationTime);
      expect(result).toMatchObject({ status: 'pending' });
      expect(result.trip).toBe(copy);
      expect(copy).toEqual(original);
    };
    declining(copy => { copy.plan.bookings[2].options[1].priceScope = 'page_reference'; });
    declining(() => {}, now + 3 * 3600_000);
    declining(copy => { copy.draft.notes += ' 因伤必须无障碍。'; });
    declining(copy => { copy.bookedIds.push('hotel-0'); });
    declining(copy => { copy.draft.budget = 419; });
  });

  it('普通首次生成的地图收尾可以选择组合，浏览/补查地图不会重选', async () => {
    const { trip } = fixture();
    const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: false };
    const signal = new AbortController().signal;
    const browse = await prepareTripMap(trip, settings, signal);
    expect(browse.plan.stay.segments?.map(segment => segment.optionIndex)).toEqual([0, 0]);
    const generated = await prepareTripMap(trip, settings, signal, undefined, undefined, undefined, { fitFlexibleVisits: true, compareInitialChoices: true });
    expect(generated.plan.stay.segments?.map(segment => segment.optionIndex)).toEqual([1, 1]);
    expect(generated.checks).toContainEqual(expect.objectContaining({ code: 'external_hotel_schedule_choice', severity: 'info' }));
    expect(request).not.toHaveBeenCalled();
  });

  it('保留会议原时段，凭备选酒店已保存的接驳解决 35 分钟时窗冲突', () => {
    const { trip, now, addHotel } = fixture();
    trip.plan.stay.segments!.pop();
    trip.plan.stay.nights = 1;
    trip.plan.nightAssignments!.pop();
    trip.plan.bookings.pop();
    trip.sources.pop();
    trip.draft.endDate = trip.plan.days[1].date;
    trip.draft.destination = '杭州';
    trip.draft.budgetHardLimit = false;
    trip.draft.budget = 600;
    trip.draft.transport = '步行';
    trip.plan.budget[0].amount = 220;
    addHotel(0, 'hotel-near', '会馆酒店', '杭州', [225]);
    const [first, second, third] = trip.plan.days;
    const [meeting] = second.items;
    Object.assign(meeting, { start: '15:45', end: '16:45' });
    trip.draft.fixedCommitments = [{ id: 'meeting', kind: 'event', date: first.date, city: '杭州', title: meeting.title, location: meeting.location, startTime: meeting.start, endTime: meeting.end }];
    Object.assign(first.items[0], { start: '15:00', end: '15:10' });
    first.items.push(meeting);
    trip.plan.days = [first, { ...third, date: second.date }];
    const [currentPlace, candidatePlace, meetingPlace] = ['江岸酒店', '会馆酒店', '会展中心'].map((name, index): Place => ({
      id: name, name, city: '杭州市', longitude: 120 + index * 0.01, latitude: 30, provider: 'amap', coordinateSystem: 'gcj02', address: name, adcode: '330100',
    }));
    trip.placeLookups = Object.fromEntries([currentPlace, candidatePlace, meetingPlace].map(place => [placeLookupKey(place.name), { candidates: [place], selectedId: place.id, selection: 'manual', checkedAt: new Date(now).toISOString() }]));
    const [from, to] = dayRouteStops(trip, 0), query = routeDirectionQuery(trip, from, to)!;
    const known = { mode: 'walking' as const, status: 'ready' as const, queriedAt: new Date(now).toISOString(), duration: 3000, distance: 4000, message: '', parts: [] };
    trip.directions = { [directionKey(query)]: known };
    const unavailable = solveHotelSchedule(trip, now);
    expect(unavailable).toMatchObject({ status: 'pending' });
    expect(unavailable.trip).toBe(trip);
    trip.directions[directionKey({ ...query, from: candidatePlace })] = { ...known, duration: 1200, distance: 1600 };
    const chosen = solveHotelSchedule(trip, now);
    expect(chosen).toMatchObject({ status: 'chosen', reason: expect.stringContaining('已保存接驳合计 20 分钟') });
    expect(chosen.trip.plan.stay.segments![0].bookingId).toBe('hotel-near');
    expect(chosen.trip.plan.days[0].items[1]).toEqual(meeting);
    expect(chosen.trip.plan.days[1]).toEqual(trip.plan.days[1]);
    expect(chosen.trip.bookedIds).toEqual(trip.bookedIds);
  });
});
