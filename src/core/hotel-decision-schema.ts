import { z } from 'zod';

export const hotelDimensions = ['price', 'location', 'room', 'quality', 'policy', 'amenity'] as const;
export const hotelVerdicts = ['positive', 'negative', 'tradeoff', 'unknown'] as const;
export const hotelFits = ['suitable', 'tradeoff', 'exclude'] as const;
export const hotelFactSchema = z.object({
  id: z.string(), candidateKey: z.string(), dimension: z.enum(hotelDimensions),
  text: z.string().max(1200), quote: z.string().max(1500), sourceId: z.string(), observedAt: z.string(),
  scope: z.enum(['property', 'room', 'reference', 'calculation']),
});
export type HotelFact = z.infer<typeof hotelFactSchema>;
export const hotelAssessmentSchema = z.object({
  key: z.string(), fit: z.enum(hotelFits),
  factors: z.array(z.object({ dimension: z.enum(hotelDimensions), verdict: z.enum(hotelVerdicts), factIds: z.array(z.string()).max(12), assessment: z.string().min(2).max(700) })).min(5).max(6),
  tradeoff: z.string().max(1000),
});
export const hotelCommuteSchema = z.object({
  candidateKey: z.string(), anchorKey: z.string(), anchorName: z.string(), mode: z.enum(['walking', 'driving', 'transit']),
  directionKey: z.string(), status: z.enum(['ready', 'partial', 'error']),
  duration: z.number().nonnegative().nullable(), distance: z.number().nonnegative().nullable(),
  cost: z.number().nonnegative().nullable(), checkedAt: z.string(),
});
export const hotelDecisionSchema = z.object({
  version: z.literal(1), inputKey: z.string().max(200000), decidedAt: z.string(),
  status: z.enum(['recommended', 'provisional', 'insufficient', 'user_selected', 'stale']),
  selectedKey: z.string().optional(), segmentKey: z.string().optional(), reason: z.string().max(2500),
  facts: z.array(hotelFactSchema).max(500), comparisons: z.array(hotelAssessmentSchema).max(240),
  commutes: z.array(hotelCommuteSchema).max(40), gaps: z.array(z.string().max(1000)).max(80),
  requirements: z.array(z.object({ id: z.string(), text: z.string(), hard: z.boolean() })).max(20),
  locations: z.array(z.object({ lookupKey: z.string(), placeId: z.string(), longitude: z.number(), latitude: z.number() })).max(100).optional(),
});
export type HotelDecision = z.infer<typeof hotelDecisionSchema>;
