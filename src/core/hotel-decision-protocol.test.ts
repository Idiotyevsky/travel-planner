import { expect, it } from 'vitest';
import { hotelComparisonProtocol } from './hotel-decision-protocol';
import type { HotelFact } from './hotel-decision-schema';

it('工具提交协议按酒店和维度限定实际引用，不暴露其他维度或日期拼接候选', () => {
  const facts = ['price', 'quality', 'policy'].map(dimension => ({ id: `${dimension}-A`, candidateKey: 'A:0', dimension } as HotelFact));
  facts.push({ id: 'quality-B', candidateKey: 'B:0', dimension: 'quality' } as HotelFact);
  const schema = hotelComparisonProtocol(['A:0', 'B:0'], facts) as any;
  expect(schema.items.oneOf.map((item: any) => item.properties.key.enum[0])).toEqual(['A:0', 'B:0']);
  const factors = schema.items.oneOf[0].properties.factors.items.oneOf;
  const quality = factors.find((item: any) => item.properties.dimension.enum[0] === 'quality').properties;
  expect(quality.factIds.items.enum).toEqual(['quality-A']);
  expect(quality.verdict.enum).toEqual(['positive', 'negative', 'tradeoff', 'unknown']);
  const room = factors.find((item: any) => item.properties.dimension.enum[0] === 'room').properties;
  expect(room.factIds.maxItems).toBe(0); expect(room.verdict.enum).toEqual(['unknown']);
  expect(JSON.stringify(hotelComparisonProtocol([], []))).not.toContain('oneOf');
});
