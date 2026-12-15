import { z } from 'zod';

export const bookingRuleSchema = z.object({ bookingId: z.string(), optionIndex: z.number().int().nonnegative().optional(), sourceId: z.string(), quote: z.string().min(6).max(1400), kind: z.enum(['booking', 'cancellation', 'conditions', 'time']) }).strict();
export type BookingRule = z.infer<typeof bookingRuleSchema>;
export const bookingRuleObservationSchema = bookingRuleSchema.extend({
  quote: z.string().max(1400), checkedAt: z.string(), binding: z.string().max(4000).optional(),
}).strip();
export type BookingRuleObservation = z.infer<typeof bookingRuleObservationSchema>;
export const bookingRuleProposalSchema = z.object({ updates: z.array(bookingRuleSchema).max(60), gaps: z.array(z.string().max(1200)).max(40) }).strict();

