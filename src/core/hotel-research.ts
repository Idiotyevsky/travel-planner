import type { ApiPolicy } from './api-usage';
import type { Source } from './types';
import { ctripPropertyId, hotelPropertyKey, type HotelCandidate } from './hotels';

export function hotelResearchPolicy(policy: ApiPolicy = 'balanced') {
  return policy === 'economy' ? { discover: 6, read: 3 } : policy === 'thorough' ? { discover: 14, read: 7 } : { discover: 10, read: 5 };
}
/** Count actual properties, excluding list pages, duplicate room/rate URLs and blocked pages. */
export function hotelResearchCoverage(sources: Source[]) {
  const discovered = new Set<string>(), read = new Set<string>();
  for (const source of sources) {
    if (source.kind !== 'web') continue;
    const id = ctripPropertyId(source.url); if (!id) continue;
    discovered.add(id); if (source.state === 'read') read.add(id);
  }
  return { discovered: discovered.size, read: read.size };
}

export function hotelComparisonCoverage(
  sources: Source[], candidates: readonly HotelCandidate[], canCompare: (candidate: HotelCandidate) => boolean,
  stay?: { checkIn: string; checkOut: string },
) {
  const properties = new Set<string>(), comparableRooms = new Set<string>(), comparableProperties = new Set<string>();
  for (const candidate of candidates) {
    const property = hotelPropertyKey(candidate, sources);
    properties.add(property);
    if (canCompare(candidate)) {
      comparableRooms.add(candidate.key);
      comparableProperties.add(property);
    }
  }
  const latestDetail = new Map<string, Source>();
  for (const source of sources) {
    if (source.kind !== 'web' || (source.state !== 'blocked' && source.state !== 'read')) continue;
    const request = source.hotelContext?.requested;
    if (stay && request && (request.checkIn !== stay.checkIn || request.checkOut !== stay.checkOut)) continue;
    const id = source.state === 'blocked' ? request?.propertyId || ctripPropertyId(source.url) : ctripPropertyId(source.url);
    if (!id) continue;
    const property = `ctrip:${id}`;
    if (!properties.has(property) || comparableProperties.has(property)) continue;
    const saved = latestDetail.get(property);
    if (!saved || Date.parse(source.queriedAt) >= Date.parse(saved.queriedAt)) latestDetail.set(property, source);
  }
  const blockedProperties = new Set([...latestDetail].flatMap(([property, source]) => source.state === 'blocked' ? [property] : []));
  return { properties, comparableProperties, comparableRooms, blockedProperties };
}

export function hotelComparisonScope(coverage: ReturnType<typeof hotelComparisonCoverage>) {
  const available = coverage.comparableProperties.size, blocked = coverage.blockedProperties.size;
  const evidence = available ? `目前只有 ${available} 家酒店具备可比较的住宿依据。` : '目前没有酒店具备可比较的住宿依据。';
  return `${evidence}${blocked ? `另有 ${blocked} 家酒店的详情页面访问受限。` : ''}`;
}
