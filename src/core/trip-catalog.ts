import { parseSavedTrip, savedTripSchema } from './storage';
import { tripSchemaVersion, type SavedTrip } from './types';

const storageProblems = {
  missing_id: '本机记录缺少行程编号。',
  invalid_storage: '本机记录的存储格式无法读取。',
  invalid_json: '原始记录无法解析为 JSON。',
  id_mismatch: '记录内的行程编号与存档编号不一致。',
  timestamp_mismatch: '记录内的保存时间与存档时间不一致。',
  invalid_revision: '本机记录的保存版本无效。',
} as const;

export type TripCatalogEntry = {
  locator: string;
  id: string | null;
  updatedAt: string | null;
  problem?: keyof typeof storageProblems;
  value?: unknown;
};
export type TripCatalog = { entries: TripCatalogEntry[]; hasUpgradeBackup: boolean };
export type TripRecoveryIssue = Pick<TripCatalogEntry, 'locator' | 'id' | 'updatedAt'> & { title?: string; reason: string; fields: string[] };

function describe(entry: TripCatalogEntry): TripRecoveryIssue {
  const { locator, id, updatedAt, problem, value } = entry;
  const base = { locator, id, updatedAt, fields: [] as string[] };
  if (problem) return { ...base, reason: storageProblems[problem] || '本机记录格式异常。' };
  const raw = value as { schemaVersion?: unknown; plan?: { title?: unknown } } | undefined;
  const title = typeof raw?.plan?.title === 'string' ? raw.plan.title.slice(0, 120) : undefined;
  const version = raw?.schemaVersion;
  if (typeof version === 'number' && Number.isInteger(version) && version > tripSchemaVersion) {
    return { ...base, title, reason: `这条记录使用第 ${version} 版数据格式，需要支持该格式的拾途版本。`, fields: ['schemaVersion'] };
  }
  const parsed = savedTripSchema.safeParse(value);
  const fields = parsed.success ? [] : [...new Set(parsed.error.issues.map(issue => issue.path.join('.')).filter(Boolean))].slice(0, 3);
  return { ...base, title, reason: fields.length ? '行程字段不完整或格式异常。' : '当前版本无法打开这条记录。', fields };
}

export function readTripCatalog(catalog: TripCatalog) {
  const trips: SavedTrip[] = [], issues: TripRecoveryIssue[] = [];
  for (const entry of catalog.entries) {
    if (!entry.problem) {
      try { trips.push(parseSavedTrip(entry.value)); continue; } catch { /* Isolate the affected record and retain its raw locator. */ }
    }
    issues.push(describe(entry));
  }
  return { trips, issues, hasUpgradeBackup: catalog.hasUpgradeBackup };
}
