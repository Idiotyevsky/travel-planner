import { z } from 'zod';
import type { AgentState } from './agent-harness';
import { agentStateSchema } from './agent-state-schema';
import { savedTripSchema } from './storage';
import { placeLookupSchema } from './types';

export const placeInvestigationSchema = z.object({
  inputKey: z.string().regex(/^p1:\d+:[a-f0-9]{16}$/),
  names: z.array(z.string().min(1)).max(1000),
  state: agentStateSchema.transform(state => state as AgentState),
  lookups: z.record(placeLookupSchema),
  sources: savedTripSchema.shape.sources,
  urls: z.array(z.string().max(8192)).max(1000),
  searches: z.array(z.tuple([z.string(), z.array(z.string()).max(60)])).max(1000),
  completed: z.array(z.string()).max(1000),
  outcome: z.array(z.string().max(1500)).max(30).optional(),
});

export type PlaceInvestigation = z.infer<typeof placeInvestigationSchema>;
export type PlaceInvestigationPersistence = { resume?: PlaceInvestigation; checkpoint: (value: PlaceInvestigation) => Promise<void> };
