import type { SavedTrip, Source } from './types';
import { ctripPropertyId, hotelCandidates, hotelPropertyKey, hotelPropertyName } from './hotels';
import type { HotelCandidate } from './hotels';

export function propertySources(trip: SavedTrip, candidate: HotelCandidate): Source[] {
  const key = hotelPropertyKey(candidate, trip.sources);
  if (key.startsWith('ctrip:')) {
    return trip.sources.filter(source => source.kind === 'web' && source.state === 'read' && ctripPropertyId(source.url) === key.slice(6));
  }
  const cited = new Set([...candidate.option.sourceIds, ...candidate.booking.sourceIds]);
  return trip.sources.filter(source => source.kind === 'web' && source.state === 'read' && !!source.content && cited.has(source.id));
}

/** Nearby properties and personal browsing history do not describe this hotel. */
export function hotelPublicBody(source: Source) {
  const content = source.content || '';
  const address = content.match(/酒店地址[：:]\s*([^；;\n]{5,160})/)?.[0];
  const main = content.split(/附近的酒店|查看过的酒店|仍未找到合适的酒店[？?]|查看更多热门城市品牌推荐/)[0];
  return address && !main.includes(address) ? `${main}\n${address}` : main;
}

export function hotelSources(trip: SavedTrip, key: string) {
  const candidate = hotelCandidates(trip).find(candidate => candidate.key === key);
  if (!candidate) return [];
  const property = hotelPropertyKey(candidate, trip.sources), name = hotelPropertyName(candidate);
  return trip.sources.filter(source => {
    if (source.kind !== 'web' || source.state !== 'read' || !source.content) return false;
    const id = ctripPropertyId(source.url);
    return property.startsWith('ctrip:') ? property === `ctrip:${id}` : !!id && source.title.includes(name);
  });
}

/** Only addresses actually read on this property's Ctrip page qualify. */
export function hotelAddressEvidence(trip: SavedTrip, key: string) {
  return hotelSources(trip, key).flatMap(source => {
    const body = hotelPublicBody(source);
    const values = [
      ...[...body.matchAll(/[|｜]\s*([^\n|｜]{5,160})/g)].map(match => match[1].trim()),
      ...[...body.matchAll(/酒店地址[：:]\s*([^；;\n]{5,160})/g)].map(match => match[1].trim()),
      ...[...body.matchAll(/坐落于([^，。\n]{5,160})/g)].map(match => match[1].trim()),
    ].filter(text => !/ICP备|公网安备|网信算备|网食备|营业执照|许可证|证号|版权所有/.test(text) && /(?:路|街|巷|村|镇|大道|小区|公寓|大厦|广场|尚都|花园).{0,40}\d|\d.{0,6}(?:号|幢|栋|座|楼|室)/.test(text));
    return [...new Set(values)].map(address => ({ address, sourceId: source.id, url: source.url, observedAt: source.queriedAt }));
  });
}
