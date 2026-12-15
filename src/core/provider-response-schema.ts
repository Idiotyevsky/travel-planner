import { z } from 'zod';

export const providerResponseSchema = z.union([
  z.object({ value: z.unknown(), observedAt: z.string().datetime() }).strict().refine(entry => entry.value !== undefined),
  z.object({ unavailable: z.literal(true) }).strict(),
]);
