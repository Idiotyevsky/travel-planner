import { z } from 'zod';
import { hotelAssessmentSchema, hotelDimensions, type HotelFact } from './hotel-decision-schema';
import { expandHotelFactRef, hotelFactRef } from './hotel-fact-refs';
import { hotelEstimateProposalSchema } from './hotel-estimate';

export const hotelProposalSchema = z.object({ selectedKey: z.string(), status: z.enum(['recommended', 'provisional', 'insufficient']), reason: z.string().min(8).max(2500), comparisons: z.array(hotelAssessmentSchema).max(240), gaps: z.array(z.string().max(1000)).max(50), estimates:z.array(hotelEstimateProposalSchema).max(12).optional() });
export type HotelProposal = z.infer<typeof hotelProposalSchema>;

export function hotelReferenceIssues(proposal: HotelProposal | undefined, facts: HotelFact[]) {
  return proposal?.comparisons.flatMap(comparison => comparison.factors.flatMap(factor => {
    const allowed = facts.filter(fact => fact.candidateKey === comparison.key && fact.dimension === factor.dimension);
    const ids = factor.factIds.map(id => { try { return expandHotelFactRef(id, facts); } catch { return id; } });
    return ids.some(id => !allowed.some(fact => fact.id === id)) || allowed.length > 0 && !ids.length
      ? [{ key: comparison.key, dimension: factor.dimension, allowed: allowed.map(fact => hotelFactRef(fact.id)) }] : [];
  })) || [];
}

/** A failed citation submission is staged, never committed. Repair only the
 * identified references so valid assessments are not regenerated and damaged. */
export function correctHotelReferences(proposal: HotelProposal | undefined, value: unknown): HotelProposal {
  if (!proposal) throw new Error('没有等待修正的酒店比较，请先完整提交');
  const { referenceCorrections } = z.object({ referenceCorrections: z.array(z.object({ key: z.string(), dimension: z.enum(hotelDimensions), factIds: z.array(z.string()).max(12) })).min(1).max(30) }).strict().parse(value);
  const next = structuredClone(proposal);
  for (const correction of referenceCorrections) {
    const factor = next.comparisons.find(comparison => comparison.key === correction.key)?.factors.find(factor => factor.dimension === correction.dimension);
    if (!factor) throw new Error('只能修正已提交比较中的酒店及维度');
    factor.factIds = correction.factIds;
  }
  return next;
}
