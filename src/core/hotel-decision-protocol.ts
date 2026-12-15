import { hotelDimensions, hotelFits, hotelVerdicts, type HotelFact } from './hotel-decision-schema';

const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const text = { type: 'string' };

/** The provider sees the same candidate/dimension boundary that the host enforces.
 * Rebuild each turn because tool reads can add new facts. Never invent citations
 * or silently turn a rejected assessment into an accepted recommendation. */
export function hotelComparisonProtocol(keys: string[], facts: HotelFact[]) {
  if (!keys.length) return { type: 'array', maxItems: 0, items: object({ key: text }) };
  return { type: 'array', maxItems: Math.min(4, keys.length), description: '深入比较2至4家不同酒店，每家选一个有竞争力的房型；其余房型保留，不必逐一重复。', items: { oneOf: keys.map(key => object({
    key: { type: 'string', enum: [key] }, fit: { type: 'string', enum: hotelFits },
    factors: { type: 'array', minItems: 5, maxItems: 6, items: { oneOf: hotelDimensions.map(dimension => {
      const ids = facts.filter(fact => fact.candidateKey === key && fact.dimension === dimension).map(fact => fact.id);
      return object({ dimension: { type: 'string', enum: [dimension] }, verdict: { type: 'string', enum: ids.length ? hotelVerdicts : ['unknown'] }, factIds: { type: 'array', maxItems: Math.min(3, ids.length), items: ids.length ? { type: 'string', enum: ids } : text }, assessment: { type: 'string', minLength: 2, maxLength: 180, description: '1至2句概括依据与取舍；引用原话用中文引号，避免破坏JSON。' } });
    }) } }, tradeoff: { type: 'string', maxLength: 200 },
  })) } };
}
