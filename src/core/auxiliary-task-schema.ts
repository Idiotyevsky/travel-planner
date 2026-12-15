import { z } from 'zod';
import { geographyTaskInputSchema, geographyTaskStateSchema } from './geography-task';
import { providerResponseSchema } from './provider-response-schema';

const responseKey = z.string().regex(/^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}:)?[a-f0-9]{64}$/);
export const auxiliaryOperationKeySchema = z.string().min(1).max(160).regex(/^[a-zA-Z0-9:_-]+$/);
const shared = {
  responses: z.record(responseKey, providerResponseSchema).refine(value => Object.keys(value).length <= 160),
  applied: z.array(auxiliaryOperationKeySchema).max(400),
  message: z.string().max(1500).optional(),
  gaps: z.array(z.string().max(1500)).max(100).optional(),
};
export const mediaTargetSchema = z.object({
  key: z.string().min(1).max(2048), title: z.string().min(1).max(1000), kind: z.enum(['hotel', 'sight']),
  sourceIds: z.array(z.string().max(1000)).max(200), imageRefs: z.array(z.string().max(1000)).max(100).optional(),
  url: z.string().max(8192).optional(), roomName: z.string().max(1000).optional(),
});
export const auxiliaryTaskSchema = z.discriminatedUnion('kind', [
  z.object({ ...shared, kind: z.literal('map'), input: geographyTaskInputSchema, state: geographyTaskStateSchema }),
  z.object({ ...shared, kind: z.literal('media'), target: mediaTargetSchema }),
  z.object({ ...shared, kind: z.literal('weather') }),
]);
export type AuxiliaryTask = z.infer<typeof auxiliaryTaskSchema>;
export type AuxiliaryTaskInput = Pick<Extract<AuxiliaryTask, { kind: 'map' }>, 'kind' | 'input'> | Pick<Extract<AuxiliaryTask, { kind: 'media' }>, 'kind' | 'target'> | { kind: 'weather' };
