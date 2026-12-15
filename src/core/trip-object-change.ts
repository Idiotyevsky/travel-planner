import { z } from 'zod';
import type { SavedTrip } from './types';

export const tripObjectChangeSchema = z.object({
  tripId: z.string().min(1).max(1000).refine(id => Boolean(id.trim())),
  commandId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  baseUpdatedAt: z.string().datetime(),
  kind: z.enum(['packing', 'booking']),
  objectId: z.string().min(1).max(1000),
  checked: z.boolean(),
}).strict();

export type TripObjectChange = z.infer<typeof tripObjectChangeSchema>;
export type TripObjectIntent = Pick<TripObjectChange, 'kind' | 'objectId' | 'checked'>;
export type TripObjectReceipt = { trip: SavedTrip; revision: number };
export const objectConflictText = '这项准备或预订已在其他窗口变更，请重新核对后再保存。';

export class TripObjectConflict extends Error {
  readonly code = 'trip_object_conflict';
  constructor(readonly scope: Pick<TripObjectChange, 'kind' | 'objectId'>) { super(objectConflictText); }
}
