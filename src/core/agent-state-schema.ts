import { z } from 'zod';
import { apiRunSchema } from './api-usage';
import { researchEventSchema } from './types';

const messageSchema = z.object({ role: z.enum(['system', 'user', 'assistant', 'tool']), content: z.string().max(1000000).nullish(), tool_calls: z.array(z.object({ id: z.string(), type: z.literal('function'), function: z.object({ name: z.string(), arguments: z.string() }) })).optional(), tool_call_id: z.string().optional() });
const taskSchema = z.object({ id: z.string(), title: z.string(), status: z.enum(['pending', 'running', 'completed', 'blocked']), attempts: z.number().int().nonnegative(), acceptance: z.string(), dependsOn: z.array(z.string()) });
export const eventTailSchema = z.array(researchEventSchema).transform(events => events.slice(-200));
export const agentStateSchema = z.object({ messages: z.array(messageSchema).max(1000), events: eventTailSchema, eventsOmitted: z.number().int().nonnegative().optional(), tasks: z.array(taskSchema), round: z.number().int().nonnegative(), calls: z.number().int().nonnegative(), status: z.enum(['running', 'completed', 'limited', 'failed']), notes: z.string(), error: apiRunSchema.shape.calls.element.shape.failure,
  metrics: z.object({ compactions: z.number().int().nonnegative(), duplicateHits: z.number().int().nonnegative(), truncatedObservations: z.number().int().nonnegative(), consecutiveErrors: z.number().int().nonnegative() }).optional(),
  pendingRound: z.object({ model: z.string().min(1), tools: z.array(z.unknown()), maxTokens: z.number().int().positive(), finalTool: z.string().optional(), closingRounds: z.number().int().nonnegative() }).optional(),
  pendingTools: z.array(z.object({ callId: z.string(), eventId: z.string().uuid() })).max(4).optional() });
