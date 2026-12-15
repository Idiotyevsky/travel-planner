export const tripStorageBytes = 32_000_000;
export const tripBackupBytes = tripStorageBytes + 1024;
export const planningCheckpointBytes = 3 * tripStorageBytes + 8_000_000;
export const planningCheckpointRequestBytes = planningCheckpointBytes + 4096;

export function utf8Length(value: string) {
  return new TextEncoder().encode(value).length;
}

export function assertTripStorageSize(trip: unknown) {
  if (utf8Length(JSON.stringify(trip)) > tripStorageBytes) throw new Error('行程资料超过 32 MB，请精简后保存');
}
