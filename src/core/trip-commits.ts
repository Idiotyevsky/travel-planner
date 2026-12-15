import type { SavedTrip } from './types';
import type { TripObjectChange, TripObjectIntent } from './trip-object-change';
import { prepareScopedTripChange, type ScopedTripChange, type TripScope } from './scoped-trip-change';

const conflict = '行程在保存期间已有新修改或已删除，本次旧结果未覆盖新内容。';
export type PlanningCommitGuard = { runId: string; revision: number };
const errorCode = (error: unknown) => error && typeof error === 'object' && 'code' in error ? error.code : undefined;
export function canReplayTripCommand(error: unknown) {
  return error instanceof TypeError || error instanceof SyntaxError || error instanceof Error && error.name === 'AbortError' ||
    !!(error && typeof error === 'object' && 'retryable' in error && error.retryable === true);
}

export function withWriteVersion(trip: SavedTrip, baseUpdatedAt: string | null) {
  if (!baseUpdatedAt || trip.updatedAt > baseUpdatedAt) return trip;
  return { ...trip, updatedAt: new Date(Math.max(Date.now(), Date.parse(baseUpdatedAt) + 1)).toISOString() };
}

/** Serialize local edits against the latest committed trip. A delayed complete
 * snapshot cannot overwrite an intervening edit or resurrect a deleted record. */
export class TripCommits {
  private pending = new Map<string, Promise<unknown>>();
  private packingEdits = new Map<string, { observedAt: string; task: Promise<SavedTrip> }>();
  private ledgerReceipts = new Map<string, ScopedTripChange>();
  private removed = new Set<string>();
  constructor(private read: (id: string) => SavedTrip | undefined, private write: (trip: SavedTrip, expectedUpdatedAt: string | null, commandId?: string, planning?: PlanningCommitGuard) => Promise<SavedTrip>, private committed: (trip: SavedTrip) => void) {}
  private enqueue<T>(id: string, action: () => Promise<T>) {
    const task = (this.pending.get(id) || Promise.resolve()).catch(() => {}).then(action);
    this.pending.set(id, task);
    void task.finally(() => { if (this.pending.get(id) === task) this.pending.delete(id); }).catch(() => {});
    return task;
  }
  private accept(trip: SavedTrip) {
    const current = this.read(trip.id);
    if (current && current.updatedAt > trip.updatedAt) return current;
    this.committed(trip);
    return trip;
  }
  save(trip: SavedTrip, expectedUpdatedAt?: string | null, commandId?: string, planning?: PlanningCommitGuard) {
    const expected = this.read(trip.id);
    return this.enqueue(trip.id, async () => {
      if (this.removed.has(trip.id)) throw new Error(conflict);
      const base = commandId ? expectedUpdatedAt ?? null : expected?.updatedAt ?? null;
      // A persisted command may already have committed. The host checks its receipt
      // before comparing the original base and returns the current stored version.
      if (!commandId && (this.read(trip.id) !== expected || expectedUpdatedAt !== undefined && expectedUpdatedAt !== base)) throw new Error(conflict);
      const saved = await this.write(commandId ? trip : withWriteVersion(trip, base), base, commandId, planning);
      this.committed(saved);
      return saved;
    });
  }
  update(fallback: SavedTrip, change: (current: SavedTrip) => SavedTrip) {
    const existed = !!this.read(fallback.id);
    return this.enqueue(fallback.id, async () => {
      const current = this.read(fallback.id);
      if (this.removed.has(fallback.id) || existed && !current) throw new Error('这份行程已删除，本次操作没有重新建立旧记录。');
      const next = change(structuredClone(current || fallback));
      next.updatedAt = new Date(Math.max(Date.now(), Date.parse(current?.updatedAt || fallback.updatedAt) + 1)).toISOString();
      const saved = await this.write(next, current?.updatedAt ?? null);
      this.committed(saved);
      return saved;
    });
  }
  updateObject(observed: SavedTrip, intent: TripObjectIntent, write: (change: TripObjectChange) => Promise<SavedTrip>, reload: (id: string) => Promise<SavedTrip | null>) {
    const commandId = crypto.randomUUID();
    const packingKey = intent.kind === 'packing' ? JSON.stringify([observed.id, intent.objectId]) : undefined;
    const preceding = packingKey && this.packingEdits.get(packingKey);
    const task = this.enqueue(observed.id, async () => {
      if (this.removed.has(observed.id)) throw new Error(conflict);
      const before = preceding && preceding.observedAt === observed.updatedAt ? await preceding.task.catch(() => null) : null;
      const change = { ...intent, tripId: observed.id, commandId, baseUpdatedAt: before?.updatedAt ?? observed.updatedAt };
      try {
        let saved: SavedTrip;
        try { saved = await write(change); }
        catch (error) {
          // A transport failure can occur after the transaction committed. Replay the exact command.
          if (!canReplayTripCommand(error)) throw error;
          saved = await write(change);
        }
        return this.accept(saved);
      } catch (error) {
        if (errorCode(error) === 'trip_object_conflict') {
          const fresh = await reload(observed.id).catch(() => null);
          if (fresh) this.accept(fresh);
        }
        throw error;
      }
    });
    if (packingKey) {
      this.packingEdits.set(packingKey, { observedAt: observed.updatedAt, task });
      void task.finally(() => { if (this.packingEdits.get(packingKey)?.task === task) this.packingEdits.delete(packingKey); }).catch(() => {});
    }
    return task;
  }
  updateScoped(id: string, scope: TripScope, materialize: (current: SavedTrip) => SavedTrip, write: (command: ScopedTripChange) => Promise<SavedTrip>, reload: (id: string) => Promise<SavedTrip | null>, ledgerIntent?: string) {
    return this.enqueue(id, async () => {
      if (this.removed.has(id)) throw new Error(conflict);
      let current = this.read(id) || await reload(id);
      const receiptKey = scope.kind === 'ledger' && ledgerIntent !== undefined ? JSON.stringify([id, scope.key, ledgerIntent]) : undefined;
      for (let attempt = 0; current && attempt < 3; attempt++) {
        const pendingReceipt = receiptKey ? this.ledgerReceipts.get(receiptKey) : undefined;
        const command = pendingReceipt ?? prepareScopedTripChange(current, materialize(current), scope, crypto.randomUUID());
        if (!command.edits.length) return this.accept(current);
        try {
          let saved: SavedTrip;
          try { saved = await write(command); }
          catch (error) { if (!canReplayTripCommand(error)) throw error; saved = await write(command); }
          if (receiptKey) this.ledgerReceipts.delete(receiptKey);
          return this.accept(saved);
        } catch (error) {
          if (receiptKey) {
            if (canReplayTripCommand(error)) {
              this.ledgerReceipts.set(receiptKey, command);
              throw new Error('账目保存结果暂未确认。可用当前内容重试，系统会核对同一次保存。');
            }
            this.ledgerReceipts.delete(receiptKey);
          }
          // Recompute from the same user intent only after the host rejects the
          // old baseline. A lost response replays the exact command first.
          if (errorCode(error) !== 'trip_scope_stale' || attempt === 2) throw error;
          current = await reload(id);
          if (current) this.accept(current);
        }
      }
      throw new Error('这份行程已删除，当前修改未保存。');
    });
  }
  delete(id: string, remove: (id: string, expectedUpdatedAt: string) => Promise<void>, committed: () => void) {
    return this.enqueue(id, async () => { const current = this.read(id); if (!current) throw new Error('这份行程已删除'); await remove(id, current.updatedAt); this.removed.add(id); committed(); });
  }
}

export function setPackedItem(current: SavedTrip, item: string, checked: boolean) {
  if (!current.plan.packing.includes(item)) throw new Error('这项出行准备已不在当前行程中，请刷新后再试。');
  const items = new Set(current.packedItems || []);
  if (checked) items.add(item);
  else items.delete(item);
  return { ...current, packedItems: [...items] };
}
