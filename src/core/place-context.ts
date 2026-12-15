import { cleanPlaceName } from './media';
import { locationCity } from './trip-route';
import type { Place, SavedTrip } from './types';
import { activityHasPlace } from './location-names';
import { hotelMapName, hotelMapNames } from './map-targets';
import { placeFits } from './place-match';
import { splitPlaceScope } from './place-identity';
import { mealDietInstruction } from './meal-diet';

export function placeContext(trip: SavedTrip, name: string) {
  const scope = splitPlaceScope(name), base = scope.name;
  const matches = (item: SavedTrip['plan']['days'][number]['items'][number]) => activityHasPlace(item.location, item.title, base) || base.length >= 3 && item.location.includes(base) || item.category === 'hotel' && base === hotelMapName(trip);
  const day = trip.plan.days.find(day => (!scope.city || contextCity(day.city || '') === contextCity(scope.city)) && day.items.some(matches));
  const index = day?.items.findIndex(matches) ?? -1;
  const item = day?.items[index];
  const hotel = hotelMapNames(trip).includes(name);
  const surrounding = !hotel && /景区外|出口附近|入口附近|周边|附近|一带|外围/.test(name);
  let anchor = name.replace(/(?:景区外|景区周边|景区附近|景区出口附近|景区入口附近|出口附近|入口附近|周边|附近|一带|外围).*$/, '').trim();
  if (anchor.length < 2 || /^(?:景区|酒店|住宿处)$/.test(anchor)) {
    anchor = day?.items.slice(0, index).reverse().find(value => ['sight', 'hotel'].includes(value.category))?.location || '';
  }
  return {
    name, city: locationCity(trip, name), date: day?.date, category: hotel ? 'hotel' : item?.category,
    area: surrounding, outside: /景区外|外围|景区出口附近/.test(name), anchor: surrounding ? anchor : '',
    activity: item ? { title: item.title, description: item.description, cost: item.cost, transport: item.transport } : undefined,
    nearbyActivities: day?.items.slice(Math.max(0, index - 1), index + 2).map(value => ({ title: value.title, location: value.location, category: value.category })),
    diet: item?.category === 'meal' ? [trip.draft.diet, mealDietInstruction(trip.draft)].filter(Boolean).join('；') : undefined,
  };
}
const contextCity = (city: string) => city.replace(/市$/, '');
export function inContextCity(place: Place, city: string): boolean {
  if (!place.city || !city || city === '全国') return true;
  const a = place.city.replace(/市$/, ''), b = city.replace(/市$/, '');
  return a.includes(b) || b.includes(a) || !!place.district && (place.district === city || place.district.replace(/区|县/g, '') === city.replace(/区|县/g, ''));
}
export function distanceMeters(a: Place, b: Place): number {
  const radians = Math.PI / 180, x = (b.longitude - a.longitude) * radians * Math.cos((a.latitude + b.latitude) / 2 * radians), y = (b.latitude - a.latitude) * radians;
  return Math.hypot(x, y) * 6371000;
}
/** Reject demonstrably unsuitable choices, rather than imposing a fixed ranking on the agent. */
export function locationDecisionError(context: ReturnType<typeof placeContext>, place: Place, kind: 'specific' | 'area', known: Place[]): string | undefined {
  if (!inContextCity(place, context.city)) return '地点不在当天所在城市，请重新查询该城市。';
  if (!placeFits(context.name, place, context.category)) return '地点类型与活动不符，不能把旅店、餐馆或停车场当作景点，或把城市参考点当作具体酒店/入口。';
  if (context.outside && /第?[一二三四五六七八九十百\d]+[窟洞]|东谷|艺术区|寺内|景区内/.test(`${place.name} ${place.address}`) && !/游客.*中心|入口|出口|大门/.test(place.name)) return '这是景区内部游览点，不适合作为景区外用餐或接驳地点。请补查出入口、游客服务区或外部餐饮。';
  if (context.area && kind === 'area') {
    if (!/游客.*中心|服务区|入口|出口|门|停车场|广场|餐|饭|酒店/.test(place.name)) return '区域参考点需采用可到达的出入口、服务区或相关商户，不能把景区中心点当作景区外位置。';
    const anchor = cleanPlaceName(context.anchor).replace(/景区$/, '');
    const references = known.filter(value => anchor.length >= 2 && cleanPlaceName(value.name).includes(anchor));
    if (anchor && !cleanPlaceName(place.name + place.address).includes(anchor) && (!references.length || references.every(value => distanceMeters(value, place) > 2500))) return '该地点与活动所在区域缺少关联，请继续查询对应景区或其附近地点。';
  }
  if (context.category === 'hotel' && /餐饮|购物|景点/.test(place.type || '') && !/住宿/.test(place.type || '')) return '酒店安排不能采用餐饮、商场或景点位置。';
  return undefined;
}
