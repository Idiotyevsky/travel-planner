import { cleanPlaceName } from './media';
import { activityTransportMode, isRoadReference, isScheduledTransport } from './transport-mode';
import { specificServiceStation } from './transport-service';
import { hotelMapName, mapLocationName } from './map-targets';
import { locationCity, routeStops } from './trip-route';
import type { SavedTrip, TravelPlan } from './types';
import type { RouteStop } from './route-map';
import { matchPlace } from './place-match';
import { hotelForDate } from './hotels';
import { confirmedActivities, matchesConfirmedActivity } from './fixed-events';

type Activity = TravelPlan['days'][number]['items'][number];
const entityKey = (name: string) => cleanPlaceName(name).replace(/风景名胜区|风景区|旅游景区|景区/g, '');
const generic = (name: string) => /^(?:家|住处|市区|城区|当地|酒店周边|酒店附近|景区|景区外|餐饮区|游客中心|出发车站|附近|周边|途中|车上|(?:[A-Z]\d+)?(?:列车|火车|飞机|航班)(?:上)?)$/i.test(name);
const venueName = (name: string) => name.replace(/[（(].*?[）)]/g, '').trim();
function explicitlyExcluded(trip: SavedTrip, name: string): boolean {
  const venue = venueName(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return venue.length >= 3 && new RegExp(`(?:不去|不用去|不必去|不想去|不吃|不必专程去|不用专程去)\\s*${venue}`).test(`${trip.draft.mustVisit} ${trip.draft.description} ${trip.draft.notes}`);
}
function explicitlyRequested(trip: SavedTrip, name: string): boolean {
  const venue = venueName(name);
  if (venue.length < 3 || generic(venue)) return false;
  const requirements = `${trip.draft.mustVisit} ${trip.draft.description} ${trip.draft.notes}`;
  return requirements.includes(venue) && !explicitlyExcluded(trip, name);
}
export function isDestinationMeal(trip: SavedTrip, item: Activity): boolean {
  if (item.category !== 'meal' || !item.location.trim() || /附近|周边|一带|餐饮区|景区外|待定|未定|就近/.test(item.location) || /^(?:早餐|午餐|晚餐|简餐|当地餐厅|特色餐馆|酒店餐厅|餐馆)$/.test(item.location) || explicitlyExcluded(trip, item.location)) return false;
  if (explicitlyRequested(trip, item.location)) return true;
  return `${item.title} ${item.description}`.split(/[，。；;！？]/).some(clause => !/不必|不用|无需|不是|不作为|并非|不要/.test(clause) && /专程(?:前往|去|到|品尝|体验|吃)?|专门(?:去|前往|安排)|必吃|美食打卡|预约(?:用餐|餐位)|已(?:订餐|预约餐位)/.test(clause));
}
function attractionName(trip: SavedTrip, stop: RouteStop): string {
  if (!stop.items.some(item => item.category === 'sight') || explicitlyRequested(trip, stop.name)) return stop.name;
  // One visit to a museum/park is one map stop, even when the timeline has
  // entrance, exhibition, rest and exit activities. Named destinations stay intact.
  const parent = stop.name.match(/^(.+?(?:博物院|博物馆|风景名胜区|风景区|景区|公园))(?=.{1,})/);
  if (parent) return parent[1];
  if (stop.place && (entityKey(stop.name).endsWith(entityKey(stop.place.name)) || /古城[东南西北]门$/.test(stop.name) && /[东南西北]城墙$/.test(stop.place.name))) return stop.place.name;
  return stop.name.replace(/(?:景区)?(?:周边|一带)$/, '').trim();
}
export function outlineRouteStops(trip: SavedTrip, raw: RouteStop[], dayIndex = 0): RouteStop[] {
  const day = trip.plan.days[dayIndex], dayHotel = day && hotelForDate(trip, day.date);
  const hotel = dayHotel ? hotelMapName(trip, dayHotel) : undefined;
  const fixed = confirmedActivities(trip.draft).filter(event => event.date === day?.date);
  const isFixedStop = (stop: RouteStop) => fixed.some(event => event.location && stop.items.some(item => item.start === event.startTime && item.end === event.endTime && matchesConfirmedActivity(event, item, day?.city)));
  const mealStop = (item: Activity) => {
    const choice = trip.dining?.[day?.date + '@' + item.start + '-' + item.end];
    return item.category === 'meal' && !!choice?.selectedId && choice.location === item.location || isDestinationMeal(trip, item);
  };
  const anchors = [...new Set([
    ...raw.filter(stop => stop.items.some(item => item.category === 'hotel' || item.category === 'sight' || mealStop(item))).map(stop => attractionName(trip, stop)),
    ...raw.filter(isFixedStop).map(stop => stop.name),
    ...raw.filter(stop => !generic(stop.name) && /游客.*中心|停车场|索道站/.test(stop.name)).map(stop => stop.name),
    ...(hotel ? [hotel] : []),
  ])];
  const canonical = (stop: RouteStop) => {
    if (stop.items.some(item => item.category === 'transport') && /(?:站|机场)(?:候车厅|候机厅|进站口|出站口|站前广场)$/.test(stop.name)) return stop.name.replace(/(?:候车厅|候机厅|进站口|出站口|站前广场)$/, '');
    if (/^(?:酒店|住宿处|住宿周边)$/.test(stop.name) && hotel) return hotel;
    const same = anchors.filter(name => entityKey(name) === entityKey(stop.name));
    if (same.length === 1) return same[0];
    const hotelMatch = hotel && venueName(hotel) === venueName(stop.name) ? hotel : undefined;
    if (hotelMatch) return hotelMatch;
    const qualified = anchors.filter(name => name !== stop.name && name.endsWith(stop.name) && /游客(?:服务)?中心|停车场/.test(stop.name));
    return qualified.length === 1 ? qualified[0] : attractionName(trip, stop);
  };
  const main = raw.map((stop, index) => {
    const name = canonical(stop), anchor = anchors.includes(name);
    const keep = isFixedStop(stop) || stop.items.some(item => {
      if (name === hotel && (index === 0 || index === raw.length - 1)) return true;
      if (item.category === 'meal') return mealStop(item);
      if (item.category === 'rest') return name === hotel && /回酒店|返回酒店|酒店休息|午休|午睡|入住|寄存|退房/.test(`${item.title} ${item.description}`) || /游客.*中心|停车场|索道站/.test(name) && raw.some(candidate => canonical(candidate) === name && candidate.items.some(activity => activity.category === 'transport')) || explicitlyRequested(trip, stop.name);
      if (item.category === 'hotel' || item.category === 'sight') return !generic(name);
      if (generic(name)) return false;
      if (anchor) return true;
      const service = activityTransportMode(item, trip);
      if (isScheduledTransport(service) && specificServiceStation(name, service)) return true;
      if (isRoadReference(service) && raw.filter(point => point.items.includes(item)).length > 1) return true;
      const text = `${item.title} ${item.description} ${item.transport}`;
      if (!/地铁|公交/.test(stop.name) && (/机场|火车站|高铁站|动车站|客运站|汽车站|码头|口岸/.test(stop.name) || /火车站|机场|港口码头/.test(stop.place?.type || '') || /站(?:候车厅|进站口|出站口)?$/.test(stop.name) && /高铁|火车|列车|铁路|动车|普速|硬卧|软卧/.test(text))) return true;
      if (/游客.*中心|停车场|索道站/.test(name) && /换乘|接驳|必经|必须|乘.*车|索道/.test(text)) return true;
      return routeStops(trip.draft).includes(name) && /高铁|火车|列车|铁路|飞机|航班|动车/.test(text) || explicitlyRequested(trip, name);
    });
    return { stop, index, name, keep };
  });
  // A day made solely of transport can still show its real departure/arrival
  // locations, without turning routine meals or rest into fallback destinations.
  if (!main.some(value => value.keep)) for (const value of main) value.keep = value.stop.items.some(item => item.category === 'transport') && !generic(value.name);
  const result: { stop: RouteStop; first: number }[] = [];
  for (const value of main.filter(value => value.keep)) {
    const { stop, name, index } = value, previous = result.at(-1);
    if (previous && entityKey(previous.stop.name) === entityKey(name)) {
      previous.stop.items = [...new Set([...previous.stop.items, ...stop.items])];
      continue;
    }
    const preferred = raw.find(candidate => candidate.name === name && candidate.place);
    result.push({ first: index, stop: { ...stop, name, key: cleanPlaceName(name), place: preferred?.place || stop.place, lookupName: preferred?.name || stop.name } });
  }
  const stops = result.map((entry, index) => ({ ...entry.stop, category: entry.stop.name === hotel ? 'hotel' : ['hotel', 'sight', 'transport', 'meal'].find(category => entry.stop.items.some(item => item.category === category)) || entry.stop.category, incoming: index ? raw.slice(result[index - 1].first, entry.first + 1) : undefined }));
  const previous = trip.plan.days[dayIndex - 1]?.items.at(-1);
  if (hotel && previous && stops.length && stops[0].name !== hotel && mapLocationName(trip, previous.location, previous) === hotel && day?.city?.includes(locationCity(trip, hotel))) {
    const place = raw.find(stop => stop.name === hotel)?.place || matchPlace(hotel, trip.sources.filter(source => source.state === 'read').flatMap(source => source.places || []), 'hotel');
    stops.unshift({ name: hotel, key: cleanPlaceName(hotel), category: 'hotel', items: [], place, incoming: undefined });
  }
  return stops;
}
