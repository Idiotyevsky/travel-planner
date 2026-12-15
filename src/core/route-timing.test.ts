import { it, expect } from 'vitest';
import { demoTrip } from './demo';
import { dayRouteStops, routeDirectionQuery, placeLookupKey } from './route-map';
import { directionKey, parseDirections, savedDirection } from './directions';
import { fitFlexibleRouteTimes, routeTimeWindow } from './route-timing';
import { checkRouteTimes, revalidateTrip } from './trip-validation';
import { adjustmentCommitIssues } from './adjustment-transaction';
import { checkMobility } from './mobility';
import { tripMarkdown } from './export';
import type { Place } from './types';

function fixture() {
  const trip = demoTrip(); trip.plan.bookings = []; trip.plan.stay.segments = []; trip.draft.transport = '步行';
  trip.plan.days = [{ date: trip.draft.startDate, theme: '城市漫步', city: '杭州', items: [
    { start: '09:00', end: '09:30', category: 'sight', title: '甲公园游览', location: '甲公园', description: '', transport: '步行', cost: 0, sourceIds: [] },
    { start: '09:30', end: '11:30', category: 'sight', title: '乙公园漫步', location: '乙公园', description: '', transport: '步行', cost: 0, sourceIds: [] },
  ] }];
  trip.placeLookups = Object.fromEntries(['甲公园', '乙公园'].map((name, i) => {
    const place: Place = { id: name, name, city: '杭州市', address: `${name}路1号`, longitude: 120 + i * .01, latitude: 30, provider: 'amap', coordinateSystem: 'gcj02' };
    return [placeLookupKey(name), { checkedAt: new Date().toISOString(), selectedId: name, candidates: [place], selection: 'manual' as const }];
  }));
  const stops = dayRouteStops(trip, 0), query = routeDirectionQuery(trip, stops[0], stops[1])!;
  trip.directions = { [directionKey(query)]: { mode: 'walking', status: 'ready', queriedAt: new Date().toISOString(), duration: 773, distance: 966, message: '', parts: [{ kind: 'walking', name: '已查路线', path: [[120, 30], [120.01, 30]] }] } };
  return trip;
}
it('reserves observed walking inside a flexible stroll without moving the ending or mutating the saved input', () => {
  const trip = fixture(), original = JSON.stringify(trip), next = fitFlexibleRouteTimes(trip);
  expect(next.plan.days[0].items.map(i => [i.start, i.end])).toEqual([['09:00', '09:30'], ['09:30', '09:43'], ['09:43', '11:30']]);
  expect(checkRouteTimes(next)).toEqual([]); expect(JSON.stringify(trip)).toBe(original);
  expect(fitFlexibleRouteTimes(next)).toEqual(next);
});
it('never alters a booked, paid, fixed, short visit or a stale route', () => {
  for (const kind of ['booked', 'paid', 'fixed', 'short', 'stale', 'intervening'] as const) {
    const trip = fixture(), visit = trip.plan.days[0].items[1];
    if (kind === 'booked') visit.bookingId = 'ticket';
    if (kind === 'paid') visit.cost = 10;
    if (kind === 'short') visit.end = '09:55';
    if (kind === 'fixed') {
      trip.draft.notes = `${trip.draft.startDate}在乙公园开会，09:30到11:30`;
      trip.plan.fixedEvents = [{ date: trip.draft.startDate, title: '开会', city: '杭州', location: '乙公园', sourceText: trip.draft.notes, noSightseeing: false }];
    }
    if (kind === 'stale') Object.values(trip.directions!)[0].queriedAt = '2020-01-01T00:00:00Z';
    if (kind === 'intervening') trip.plan.days[0].items.splice(1, 0, { ...visit, category: 'meal', title: '吃饭', start: '09:30', end: '09:40' });
    expect(fitFlexibleRouteTimes(trip)).toEqual(trip);
  }
});
it('missing geometry does not erase the provider total duration', () => {
  const trip = fixture(); Object.values(trip.directions!)[0].status = 'partial';
  expect(checkRouteTimes(trip).map(c => c.code)).toEqual(['route_time_conflict']);
});
it('a destination-only transport slot already reserves its full travel time', () => {
  const trip=fixture(),day=trip.plan.days[0];
  day.items[1]={...day.items[1],category:'transport',title:'前往乙公园',start:'09:30',end:'10:00'};
  day.items.push({...day.items[1],category:'sight',title:'乙公园游览',start:'10:00',end:'11:30'});
  const stops=dayRouteStops(trip,0);
  expect(routeTimeWindow(day,stops[0],stops[1])?.available).toBe(30);
  expect(checkRouteTimes(trip)).toEqual([]);
});
it('identical rounded coordinates on one-metre turns do not make a full route partial; missing longer legs still do', () => {
  const data = (distance: number) => ({ route: { transits: [{ duration: '900', distance: '1000', segments: [{ walking: { steps: [
    { distance: String(distance), polyline: '120.1,30.1;120.1,30.1' }, { distance: '999', polyline: '120.1,30.1;120.2,30.2' },
  ] } }] }] } });
  expect(parseDirections(data(1), 'transit').status).toBe('ready');
  expect(parseDirections(data(100), 'transit').status).toBe('partial');
});

it('checks the walking cap against the current route and stops automatic scheduling of an over-limit walk', () => {
  const trip = fixture();
  trip.draft.mobility = { maxWalkingMeters: 400 };
  const conflict = checkMobility(trip)[0];
  expect(conflict).toMatchObject({ severity: 'error', code: 'mobility_walking_conflict', message: expect.stringContaining('966 米') });
  expect(fitFlexibleRouteTimes(trip)).toEqual(trip);
  expect(adjustmentCommitIssues(fixture(), trip)).toContain(conflict.message);
  expect(tripMarkdown(trip)).toContain(conflict.message);
  const reopened = revalidateTrip(trip);
  reopened.draft.mobility = { maxWalkingMeters: 966 };
  expect(revalidateTrip(reopened).checks).not.toContainEqual(conflict);
  expect(checkMobility(reopened)).toEqual([]);
  Object.values(reopened.directions!)[0].queriedAt = '2000-01-01T00:00:00Z';
  expect(checkMobility(reopened)).toMatchObject([{ severity: 'warning', code: 'mobility_walking_pending' }]);
});

it('distinguishes a transit walking total, zero walking and a legacy route without walking data', () => {
  const trip = fixture();
  trip.draft.transport = '公交';
  trip.plan.days[0].items[1].transport = '地铁';
  trip.draft.mobility = { maxWalkingMeters: 400 };
  const [from, to] = dayRouteStops(trip, 0);
  const query = routeDirectionQuery(trip, from, to)!;
  const observed = { distance: '8500', duration: '1600', segments: [{ bus: { buslines: [{ polyline: '120,30;120.01,30' }] } }] };
  const parse = (value: unknown) => parseDirections({ route: { transits: [{ ...observed, walking_distance: value }] } }, 'transit');
  const key = directionKey(query);
  trip.directions = { [key]: parse('510') };
  expect(checkMobility(trip)).toMatchObject([{ code: 'mobility_walking_conflict', message: expect.stringContaining('510 米') }]);
  trip.directions[key] = parse('0');
  expect(checkMobility(trip)).toEqual([]);
  trip.directions[key] = parse(undefined);
  expect(checkMobility(trip)).toMatchObject([{ code: 'mobility_walking_pending' }]);

  const first = { ...query, to: { ...query.to, longitude: 120.005 }, mode: 'walking' as const };
  const second = { ...query, from: first.to };
  trip.directions = {
    [directionKey(first)]: { ...parse(undefined), mode: 'walking', distance: 100 },
    [directionKey(second)]: parse('350'),
  };
  expect(savedDirection(trip.directions, { ...query, via: [first, second] })?.walkingDistance).toBe(450);
});

it('keeps unproven travel access pending and flags an actual staircase independently of map distances', () => {
  const trip = fixture(), day = trip.plan.days[0], [park, stairs] = day.items;
  trip.draft.mobility = { stepFree: true };
  stairs.description = '从正门进入，必须走楼梯。';
  park.sourceIds = ['local-access'];
  const source = { id: 'local-access', title: park.location, url: 'https://example.com/access', excerpt: '', queriedAt: new Date().toISOString(), kind: 'web' as const, state: 'read' as const, content: '园内已设置电梯。' };
  trip.sources = [source];
  expect(checkMobility(trip)).toMatchObject([
    { code: 'mobility_step_free_pending', message: expect.stringContaining('换乘') },
    { code: 'mobility_step_free_pending', scope: `${day.date}:${park.start}` },
    { code: 'mobility_step_free_conflict', scope: `${day.date}:${stairs.start}` },
  ]);
  source.content = '从公园北门入口至东侧游览区全程无台阶。';
  park.description = '经公园南门入口前往东侧游览区。';
  expect(checkMobility(trip).filter(check => check.scope === `${day.date}:${park.start}`)).toMatchObject([{ code: 'mobility_step_free_pending' }]);
  park.description = '经公园北门入口前往东侧游览区。';
  expect(checkMobility(trip).filter(check => check.scope === `${day.date}:${park.start}`)).toEqual([]);
  source.content = '从公园北门入口至东侧游览区必须走楼梯。';
  expect(checkMobility(trip).filter(check => check.scope === `${day.date}:${park.start}`)).toMatchObject([{ code: 'mobility_step_free_conflict' }]);
  source.title = '丙公园';
  expect(checkMobility(trip).filter(check => check.scope === `${day.date}:${park.start}`)).toMatchObject([{ code: 'mobility_step_free_pending' }]);
});
