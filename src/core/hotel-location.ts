import type { Place, SavedTrip } from './types';
import { hotelCandidates, hotelPropertyName } from './hotels';
import { hotelAddressEvidence } from './hotel-evidence';
import { matchPlace, placeFits } from './place-match';
import { cleanPlaceName } from './media';

const normalized = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\s·•,，。()（）/、—-]/g, '');
const cityName = (value: string) => normalized(value).replace(/市$/, '');
const stem = (name: string, city: string) => {
  let value = normalized(name.replace(/[（(][^）)]*[）)]/g, ''));
  const prefix = cityName(city); if (prefix && value.startsWith(prefix)) value = value.slice(prefix.length).replace(/^市/, '');
  return value;
};
export function sameHotelAddress(a: string, b: string) {
  const left = normalized(a), right = normalized(b), shorter = left.length <= right.length ? left : right;
  // A road name, landmark, or building name without a numbered address is not enough.
  return shorter.length >= 7 && /\d.{0,6}(?:号|幢|栋|座|楼|室)/.test(shorter) && (left.endsWith(right) || right.endsWith(left));
}

/** Branch suffixes may differ across sites. A distinctive property name, the same
 * city, a specific matching address, and a unique observed POI together identify it. */
export function matchHotelLocation(trip: SavedTrip, name: string, places: Place[], city?: string) {
  const hotel = hotelCandidates(trip).filter(candidate => hotelPropertyName(candidate) === name);
  const expectedCity = city && city !== '全国' ? city : hotel.find(candidate => candidate.booking.city)?.booking.city;
  const eligible = places.filter(place => placeFits(name, place, 'hotel') && place.precision !== 'city' && (!expectedCity || !place.city || cityName(place.city) === cityName(expectedCity)));
  const exact = matchPlace(name, eligible, 'hotel');
  if (exact) return { place: exact, kind: 'exact' as const, evidenceUrls: [] as string[], reason: '采用名称、城市与酒店类型匹配的实际地点。' };
  if (!expectedCity || expectedCity === '全国') return;
  const propertyStem = stem(name, expectedCity);
  if (propertyStem.replace(/商务|快捷|酒店|宾馆|旅馆|民宿|公寓|住宿/g, '').length < 2) return;
  const addresses = hotel.flatMap(candidate => hotelAddressEvidence(trip, candidate.key));
  const matched = eligible.flatMap(place => {
    if (!place.city || cityName(place.city) !== cityName(expectedCity) || stem(place.name, expectedCity) !== propertyStem) return [];
    const evidence = addresses.filter(evidence => sameHotelAddress(evidence.address, place.address));
    return evidence.length ? [{ place, evidence }] : [];
  });
  const unique = [...new Map(matched.map(match => [match.place.id, match])).values()];
  if (unique.length !== 1) return;
  const { place, evidence } = unique[0];
  return { place, kind: 'specific' as const, evidenceUrls: [...new Set(evidence.map(value => value.url))], reason: `携程与高德的分店名称不同；酒店主体、城市及具体地址“${place.address}”一致，采用唯一匹配的实际门店。` };
}

/** Local reconciliation only: no model, network, fabricated point, or itinerary edit. */
export function bindHotelLocationEvidence(trip: SavedTrip): string[] {
  const changed: string[] = [];
  const candidates = hotelCandidates(trip), names = [...new Set(candidates.map(hotelPropertyName))];
  for (const name of names) {
    const key = cleanPlaceName(name), previous = trip.placeLookups?.[key];
    if (previous?.selectedId || previous?.selection === 'manual') continue;
    const places = [...new Map([...(previous?.candidates || []), ...trip.sources.flatMap(source => source.state === 'read' ? source.places || [] : [])].map(place => [place.id, place])).values()];
    const match = matchHotelLocation(trip, name, places, previous?.queryCity);
    if (!match) continue;
    const sources = trip.sources.filter(source => source.state === 'read' && source.places?.some(place => place.id === match.place.id));
    // A legacy lookup without a map Source still carries an actual observed POI.
    trip.placeLookups = { ...trip.placeLookups, [key]: { ...previous, candidates: previous?.candidates.some(place => place.id === match.place.id) ? previous.candidates : [...(previous?.candidates || []), match.place], selectedId: match.place.id, checkedAt: previous?.checkedAt || sources[0]?.queriedAt || trip.updatedAt, queryCity: previous?.queryCity || match.place.city, resolverVersion: 5, queryStatus: 'success', queryError: undefined, selection: 'automatic', decision: { kind: match.kind, reason: match.reason, evidenceUrls: [...new Set([...match.evidenceUrls, ...sources.map(source => source.url)])].slice(0, 8) } } };
    changed.push(name);
  }
  const resolved = new Set(changed.map(cleanPlaceName));
  if (trip.hotelMapPreparation) {
    trip.hotelMapPreparation.missingPlaces = trip.hotelMapPreparation.missingPlaces.filter(name => !resolved.has(cleanPlaceName(name)));
    if (!trip.hotelMapPreparation.missingPlaces.length) trip.hotelMapPreparation.message = '酒店与主要景点位置已保存，打开比较地图直接使用。';
  }
  if (trip.mapPreparation) {
    trip.mapPreparation.missingPlaces = trip.mapPreparation.missingPlaces.filter(name => !resolved.has(cleanPlaceName(name)));
    if (!trip.mapPreparation.missingPlaces.length && !trip.mapPreparation.missingRoutes) { trip.mapPreparation.status = 'ready'; trip.mapPreparation.message = '主要地点与路线已保存。'; }
  }
  if (changed.length && trip.plan.hotelDecision && !['user_selected', 'stale'].includes(trip.plan.hotelDecision.status)) {
    const affected = candidates.filter(candidate => changed.includes(hotelPropertyName(candidate)) && trip.plan.hotelDecision!.comparisons.some(comparison => comparison.key === candidate.key));
    if (affected.length) {
      trip.plan.hotelDecision.status = 'stale';
      trip.plan.hotelDecision.gaps = [...new Set([...trip.plan.hotelDecision.gaps, `已在本机补齐${[...new Set(affected.map(hotelPropertyName))].join('、')}的位置；原比较中的相关位置缺口说明已过时，原有排序保留供参考。`])].slice(-80);
    }
  }
  return changed;
}
