import { z } from 'zod';
import type { Operation } from './types';

export const dispatchPolicySchema = z.object({
  essential: z.boolean(),
  reservedModels: z.number().int().min(0).max(36),
  reservedServices: z.number().int().min(0).max(100),
  keepModels: z.number().int().min(0).max(36),
});

export const hostAdmissionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('desktop'), generation: z.number().int().safe().positive() }),
  z.object({ kind: z.literal('preview'), token: z.string().uuid() }),
]);
export type HostAdmission = z.infer<typeof hostAdmissionSchema>;

export type DispatchPermit = { id: string; input: string };
export type ApiDispatch = (operation: Operation, payload: unknown, signal: AbortSignal | undefined, permit: DispatchPermit) => Promise<unknown>;

export function definitelyNotAdmitted(error: unknown) {
  return !!error && typeof error === 'object' && 'dispatchState' in error && error.dispatchState === 'not_admitted';
}
