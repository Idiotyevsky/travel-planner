import { z } from 'zod';
import { parseSavedTrip, savedTripSchema } from './storage';
import { assertTripStorageSize, tripBackupBytes, utf8Length } from './trip-size';
import type { SavedTrip } from './types';
import { assertCompatibleBackupSize, prepareCompatibleTrip } from './compatible-backup';

const backupMarker = 'shitu-trip';
const manifestSchema = z.object({ format: z.literal(backupMarker), version: z.literal(1), sha256: z.string().regex(/^[a-f0-9]{64}$/) });

export async function backupDigest(contents: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(contents));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

function checksum(trip: unknown) {
  const canonical = JSON.stringify(trip, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
    : value);
  return backupDigest(canonical);
}

export async function encodeTripBackup(trip: SavedTrip) {
  const payload = savedTripSchema.parse(trip);
  // Keep the original trip fields at the top level for readers of older exports.
  const metadata = { format: backupMarker, version: 1, sha256: await checksum(payload) };
  assertTripStorageSize(payload);
  const contents = JSON.stringify({ ...payload, shituBackup: metadata });
  await decodeTripBackup(contents);
  return contents;
}

export async function encodeCompatibleTripBackup(original: SavedTrip) {
  const { trip } = prepareCompatibleTrip(original);
  trip.id = crypto.randomUUID();
  trip.apiRuns = trip.apiRuns?.map(run => run.tripId === original.id ? { ...run, tripId: trip.id } : run);
  assertCompatibleBackupSize(JSON.stringify(trip));
  const contents = await encodeTripBackup(trip);
  assertCompatibleBackupSize(contents);
  return contents;
}

export async function decodeTripBackup(contents: string): Promise<SavedTrip> {
  if (utf8Length(contents) > tripBackupBytes) throw new Error('行程备份超过 32 MB');
  const decoded: unknown = JSON.parse(contents);
  if (decoded && typeof decoded === 'object' && 'shituBackup' in decoded) {
    const { shituBackup, ...payload } = decoded;
    const manifest = manifestSchema.safeParse(shituBackup);
    if (!manifest.success) throw new Error('备份格式版本不受支持，原始文件仍可保留');
    if (await checksum(payload) !== manifest.data.sha256) throw new Error('备份校验失败，文件内容可能不完整或被修改');
    const trip = parseSavedTrip(payload);
    assertTripStorageSize(trip);
    return trip;
  }
  const trip = parseSavedTrip(decoded);
  assertTripStorageSize(trip);
  return trip;
}
