import { demoTrip } from '../demo';
import { directionKey } from '../directions';
import { detailedDayRouteStops, placeLookupKey, routeDirectionQuery } from '../route-map';
import type { LocalScheduleEdit, TravelPlan } from '../types';

type Item = TravelPlan['days'][number]['items'][number];
const activity = (location: string, title: string, start: string, end: string, category: Item['category'] = 'sight'): Item => ({
  location, title, start, end, category, description: '', transport: '步行', sourceIds: [], cost: 0,
});

export function crossDayScheduleFixture(now = Date.now()) {
  const trip = demoTrip();
  trip.kind = 'ai';
  trip.plan.title = '跨日移动活动验收';
  Object.assign(trip.draft, { startDate: '2026-04-02', endDate: '2026-04-04', startTime: '09:00', endTime: '18:00', mustVisit: '', transport: '步行' });
  trip.plan.bookings = [];
  trip.plan.stay = { area: '', reason: '', nightlyBudget: null, nights: 0 };
  trip.plan.nightAssignments = undefined;
  trip.plan.budget = [{ category: '门票与体验', amount: 30, note: '公园预计费用' }];
  trip.plan.budgetStrategy = undefined;
  const tea = activity('龙井茶室', '上午茶歇', '09:00', '09:25', 'meal');
  const park = { ...activity('甲公园', '甲公园游览', '09:45', '10:15'), cost: 30, sourceIds: ['park-hours'], transport: '从龙井茶室步行前往' };
  const meeting = activity('碑廊', '碑廊早会', '10:35', '11:10', 'rest');
  const tour = activity('印坊', '印坊讲解', '09:00', '09:30');
  const street = activity('乙街', '乙街自由活动', '10:25', '10:55');
  const library = activity('图书馆', '图书馆会面', '11:15', '12:00', 'rest');
  trip.plan.days = [
    { date: '2026-04-02', theme: '茶室与碑廊', city: '杭州', timeZone: 'Asia/Shanghai', items: [tea, park, meeting] },
    { date: '2026-04-03', theme: '走访印坊', city: '杭州市', timeZone: 'Asia/Shanghai', items: [tour, street, library] },
    { date: '2026-04-04', theme: '返程', city: '杭州', timeZone: 'Asia/Shanghai', items: [activity('', '归家前整理', '09:15', '10:00', 'rest')] },
  ];
  const [firstDay, secondDay] = trip.plan.days;
  trip.draft.fixedCommitments = ([[firstDay, meeting], [secondDay, library]] as const).map(([day, fixed], index) => ({
    id: `fixed-${index}`, kind: 'event', date: day.date, city: '杭州', title: fixed.title, location: fixed.location, startTime: fixed.start, endTime: fixed.end,
  }));
  const queriedAt = new Date(now).toISOString();
  trip.sources = [{ id: 'park-hours', kind: 'web', title: '甲公园开放时段', url: 'https://example.org/park', state: 'read', queriedAt, excerpt: '',
    content: [firstDay, secondDay].map(day => `甲公园 ${day.date} 开放时间：09:00–11:00`).join('\n') }];
  trip.placeLookups = Object.fromEntries([tea, park, meeting, tour, street, library].map(({ location }, index) => [placeLookupKey(location), {
    checkedAt: queriedAt, selectedId: location, selection: 'manual', candidates: [{ id: location, name: location, city: '杭州市', address: location,
      longitude: 120 + index * .005, latitude: 30, provider: 'amap', coordinateSystem: 'gcj02' }],
  }]));
  trip.directions = {};
  const proposed = { ...trip, plan: { ...trip.plan, days: [
    { ...firstDay, items: [tea, meeting] }, { ...secondDay, items: [tour, park, street, library] }, trip.plan.days[2],
  ] } };
  const routes = new Map<string, string>();
  for (const snapshot of [trip, proposed]) for (const index of [0, 1]) {
    const stops = detailedDayRouteStops(snapshot, index);
    for (const [position, to] of stops.slice(1).entries()) {
      const from = stops[position], query = routeDirectionQuery(snapshot, from, to)!;
      const leg = `${from.name}→${to.name}`, key = directionKey(query);
      routes.set(leg, key);
      trip.directions[key] = { mode: 'walking', status: 'ready', queriedAt, duration: leg === '甲公园→乙街' ? 900 : 480, distance: 500, message: '',
        parts: [{ kind: 'walking', name: '步行', path: [[query.from.longitude, query.from.latitude], [query.to.longitude, query.to.latitude]] }] };
    }
  }
  const edit: LocalScheduleEdit = { date: firstDay.date, targetDate: secondDay.date, activity: park, start: park.start, end: park.end };
  return { trip, edit, now, sourceLink: routes.get('龙井茶室→碑廊')!, targetLink: routes.get('甲公园→乙街')! };
}
