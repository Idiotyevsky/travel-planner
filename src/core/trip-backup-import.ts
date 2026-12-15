import { z } from 'zod';
import { prepareTripWrite } from './planning-submission';
import { backupDigest, decodeTripBackup } from './trip-backup';
import { canReplayTripCommand, type TripCommits } from './trip-commits';
import type { SavedTrip } from './types';

const pendingImportSchema = z.object({ id: z.string().uuid(), updatedAt: z.string().datetime() });
type PendingImport = z.infer<typeof pendingImportSchema>;
type ImportStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export class TripBackupImports {
  private pending = new Map<string, PendingImport>();

  constructor(private readonly storage: () => ImportStorage = () => localStorage) {}

  private read(key: string) {
    const pending = this.pending.get(key);
    if (pending) return pending;
    try {
      const saved = this.storage().getItem(key);
      if (saved) return pendingImportSchema.parse(JSON.parse(saved));
    } catch { /* Import can still proceed if browser storage is unavailable. */ }
  }

  private keep(key: string, pending: PendingImport) {
    this.pending.set(key, pending);
    try { this.storage().setItem(key, JSON.stringify(pending)); }
    catch { /* The in-memory receipt remains available in this window. */ }
  }

  private clear(key: string) {
    // A confirmed import releases the receipt so an explicit later import can create another copy.
    this.pending.delete(key);
    try { this.storage().removeItem(key); }
    catch { /* Storage may have become unavailable since the file was selected. */ }
  }

  async import(contents: string, save: TripCommits['save'], load: (id: string) => Promise<SavedTrip | undefined>) {
    const trip = await decodeTripBackup(contents);
    const key = `shitu-backup-import.v1:${await backupDigest(contents)}`;
    const previous = this.read(key);
    const target = previous ?? { id: crypto.randomUUID(), updatedAt: new Date().toISOString() };
    if (previous) {
      let existing: SavedTrip | undefined;
      try { existing = await load(target.id); }
      catch (error) { throw new Error('暂时无法核对上次导入结果，请重新选择同一文件继续。', { cause: error }); }
      if (existing) {
        this.clear(key);
        return existing;
      }
    }
    const copy = prepareTripWrite({
      ...trip, ...target,
      apiRuns: trip.apiRuns?.map(run => run.tripId === trip.id ? { ...run, tripId: target.id } : run),
    });
    this.keep(key, target);
    const commit = () => save(copy, null, `backup-import:${target.id}`);
    let saved: SavedTrip;
    try {
      try { saved = await commit(); }
      catch (error) {
        if (!canReplayTripCommand(error)) throw error;
        saved = await commit();
      }
    } catch (error) {
      if (canReplayTripCommand(error)) throw new Error('导入结果暂未确认，请重新选择同一文件继续核对。', { cause: error });
      throw error;
    }
    this.clear(key);
    return saved;
  }
}
