import { z } from 'zod';
import {
  CHINA_PROVINCE_CITIES,
  PROVINCE_ORDER,
  lookupGazetteerPlace,
  type GazetteerPlace,
} from '../data/china-cities';
import type { DestinationProposal } from './traveler-memory';
import type { SavedTrip } from './types';

export const FOOTPRINTS_STORAGE_KEY = 'shitu.travel-footprints.v1';

export type FootprintStatus = 'visited' | 'want' | 'avoid';
export type FootprintPolicy = 'explore' | 'balanced' | 'revisit';

export const FOOTPRINT_POLICY_META: Record<
  FootprintPolicy,
  { label: string; short: string; desc: string }
> = {
  explore: {
    label: '探索新地方',
    short: '探索新地',
    desc: '主动推荐时避开已去过的城市',
  },
  balanced: {
    label: '新鲜与熟悉',
    short: '新鲜与熟悉',
    desc: '优先新去处，也允许标了“愿意重游”的城市',
  },
  revisit: {
    label: '故地重游',
    short: '故地重游',
    desc: '从去过的城市里发现新玩法与未逛过的角落',
  },
};

export const footprintEntrySchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(40),
  province: z.string().trim().min(1).max(30),
  country: z.string().trim().max(30).optional(),
  status: z.enum(['visited', 'want', 'avoid']).default('visited'),
  revisit: z.boolean().optional(),
  visitTime: z.string().trim().max(40).optional(),
  visitCount: z.number().int().min(1).max(99).optional(),
  spots: z.array(z.string().trim().min(1).max(40)).max(60).default([]),
  note: z.string().trim().max(240).optional(),
  lng: z.number().optional(),
  lat: z.number().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type FootprintEntry = z.infer<typeof footprintEntrySchema>;

export const recentRecommendationSchema = z.object({
  city: z.string().trim().min(1).max(40),
  at: z.string().min(1),
});
export type RecentRecommendation = z.infer<typeof recentRecommendationSchema>;

export const footprintsStoreSchema = z.object({
  version: z.literal(1).default(1),
  policy: z.enum(['explore', 'balanced', 'revisit']).default('explore'),
  entries: z.array(footprintEntrySchema).max(600).default([]),
  recentRecommendations: z.array(recentRecommendationSchema).max(36).default([]),
  dismissedTripIds: z.array(z.string().trim().min(1).max(80)).max(120).default([]),
});
export type FootprintsStore = z.infer<typeof footprintsStoreSchema>;

export function defaultFootprintsStore(): FootprintsStore {
  return {
    version: 1,
    policy: 'explore',
    entries: [],
    recentRecommendations: [],
    dismissedTripIds: [],
  };
}

export function loadFootprints(): FootprintsStore {
  try {
    const raw = localStorage.getItem(FOOTPRINTS_STORAGE_KEY);
    if (!raw) return defaultFootprintsStore();
    const parsed = footprintsStoreSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return defaultFootprintsStore();
    // Backfill older manual entries without changing their identity or user-entered metadata.
    for (const entry of parsed.data.entries) {
      if (entry.country || entry.lng != null || entry.lat != null) continue;
      const city = lookupGazetteerPlace(entry.name).place;
      if (!city || city.lng == null || city.lat == null) continue;
      if (entry.name !== city.name && entry.name !== city.name + "市") continue;
      if (entry.province !== city.province && entry.province !== '海外') continue;
      entry.province = city.province;
      entry.name = city.name;
      entry.lng = city.lng;
      entry.lat = city.lat;
    }
    return parsed.data;
  } catch {
    return defaultFootprintsStore();
  }
}

export function saveFootprints(store: FootprintsStore): FootprintsStore {
  const safe = footprintsStoreSchema.parse(store);
  try {
    localStorage.setItem(FOOTPRINTS_STORAGE_KEY, JSON.stringify(safe));
  } catch {
    // ignore quota errors
  }
  return safe;
}

/** Normalize a city/town label for matching while keeping sub-destinations distinct (e.g. "大理沙溪" -> "沙溪"). */
export function canonicalPlaceName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[（(][^）)]*[）)]/g, '')
    .trim();
  if (!cleaned) return '';

  // Handle compound forms like "大理沙溪" / "云南·沙溪" / "丽江束河" where the tail is a known independent town.
  const parts = cleaned.split(/[·\s\-—/]+/).filter(Boolean);
  if (parts.length >= 2) {
    const tail = parts[parts.length - 1];
    const tailHit = lookupGazetteerPlace(tail);
    if (tailHit.place) return tailHit.place.name;
  }

  // Also check 4+ char compound Chinese names without separator, e.g. "大理沙溪" -> suffix "沙溪"
  if (cleaned.length >= 4 && !lookupGazetteerPlace(cleaned).place) {
    for (let len = Math.min(4, cleaned.length - 2); len >= 2; len--) {
      const suffix = cleaned.slice(cleaned.length - len);
      const hit = lookupGazetteerPlace(suffix);
      if (hit.place && hit.place.name === suffix) return hit.place.name;
    }
  }

  const direct = lookupGazetteerPlace(cleaned);
  if (direct.place) return direct.place.name;

  return cleaned.replace(/(?:市|省|特别行政区|自治区)$/u, '').trim() || cleaned;
}

export function samePlaceName(a: string, b: string): boolean {
  const na = canonicalPlaceName(a).toLowerCase();
  const nb = canonicalPlaceName(b).toLowerCase();
  return Boolean(na && nb && na === nb);
}

function makeId(name: string, province: string): string {
  return `fp_${province}_${name}`.replace(/\s+/g, '_');
}

function mergeSpots(existing: string[], incoming?: string[]): string[] {
  if (!incoming?.length) return existing;
  const seen = new Set(existing.map((s) => s.trim().toLowerCase()));
  const out = [...existing];
  for (const item of incoming) {
    const t = item.trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out.slice(0, 60);
}

export type UpsertFootprintInput = {
  id?: string;
  name: string;
  province?: string;
  country?: string;
  status?: FootprintStatus;
  revisit?: boolean;
  visitTime?: string;
  visitCount?: number;
  spots?: string[];
  replaceSpots?: boolean;
  note?: string;
  lng?: number;
  lat?: number;
};

export function resolvePlaceMeta(name: string, provinceHint?: string): {
  name: string;
  province: string;
  country?: string;
  lng?: number;
  lat?: number;
  spotHint?: string;
  place?: GazetteerPlace;
} {
  const cleaned = name.trim();
  const hit = lookupGazetteerPlace(cleaned);
  if (hit.place) {
    return {
      name: hit.place.name,
      province: provinceHint || hit.place.province,
      country: hit.place.country,
      lng: hit.place.lng,
      lat: hit.place.lat,
      spotHint: hit.spotHint,
      place: hit.place,
    };
  }

  // Try canonical extraction for compound strings like "大理沙溪"
  const canon = canonicalPlaceName(cleaned);
  if (canon && canon !== cleaned) {
    const hit2 = lookupGazetteerPlace(canon);
    if (hit2.place) {
      return {
        name: hit2.place.name,
        province: provinceHint || hit2.place.province,
        country: hit2.place.country,
        lng: hit2.place.lng,
        lat: hit2.place.lat,
        place: hit2.place,
      };
    }
  }

  // Fallback for custom domestic town or overseas city
  const province = provinceHint?.trim() || '海外';
  return {
    name: cleaned.replace(/(?:市)$/u, '').trim() || cleaned,
    province,
  };
}

export function upsertFootprint(
  store: FootprintsStore,
  input: UpsertFootprintInput,
): { store: FootprintsStore; entry: FootprintEntry; created: boolean } {
  const now = new Date().toISOString();
  const resolved = resolvePlaceMeta(input.name, input.province);
  const existingIdx = store.entries.findIndex(
    (e) => (input.id && e.id === input.id) || samePlaceName(e.name, resolved.name),
  );
  const incomingSpots = [
    ...(input.spots || []),
    ...(resolved.spotHint ? [resolved.spotHint] : []),
  ];

  if (existingIdx >= 0) {
    const prev = store.entries[existingIdx];
    const nextEntry: FootprintEntry = {
      ...prev,
      name: resolved.name,
      province: input.province?.trim() || prev.province || resolved.province,
      country: input.country ?? prev.country ?? resolved.country,
      status: input.status ?? prev.status,
      revisit: input.revisit !== undefined ? input.revisit : prev.revisit,
      visitTime: input.visitTime !== undefined ? input.visitTime.trim() || undefined : prev.visitTime,
      visitCount: input.visitCount !== undefined ? input.visitCount : prev.visitCount,
      spots: input.replaceSpots
        ? mergeSpots([], input.spots || [])
        : mergeSpots(prev.spots, incomingSpots),
      note: input.note !== undefined ? input.note.trim() || undefined : prev.note,
      lng: input.lng ?? prev.lng ?? resolved.lng,
      lat: input.lat ?? prev.lat ?? resolved.lat,
      updatedAt: now,
    };
    const entries = [...store.entries];
    entries[existingIdx] = nextEntry;
    return { store: { ...store, entries }, entry: nextEntry, created: false };
  }

  const entry: FootprintEntry = {
    id: input.id || makeId(resolved.name, resolved.province),
    name: resolved.name,
    province: resolved.province,
    country: input.country || resolved.country,
    status: input.status || 'visited',
    revisit: input.revisit,
    visitTime: input.visitTime?.trim() || undefined,
    visitCount: input.visitCount,
    spots: mergeSpots([], incomingSpots),
    note: input.note?.trim() || undefined,
    lng: input.lng ?? resolved.lng,
    lat: input.lat ?? resolved.lat,
    createdAt: now,
    updatedAt: now,
  };

  return {
    store: { ...store, entries: [entry, ...store.entries] },
    entry,
    created: true,
  };
}

export function removeFootprint(store: FootprintsStore, id: string): FootprintsStore {
  return {
    ...store,
    entries: store.entries.filter((e) => e.id !== id),
  };
}

export function toggleProvinceCityVisited(
  store: FootprintsStore,
  cityName: string,
  province: string,
): { store: FootprintsStore; visited: boolean; entry?: FootprintEntry } {
  const existing = store.entries.find((e) => samePlaceName(e.name, cityName));
  if (existing && existing.status === 'visited') {
    return { store: removeFootprint(store, existing.id), visited: false };
  }
  const { store: next, entry } = upsertFootprint(store, {
    name: cityName,
    province,
    status: 'visited',
  });
  return { store: next, visited: true, entry };
}

export function setFootprintStatus(
  store: FootprintsStore,
  cityName: string,
  status: FootprintStatus,
  provinceHint?: string,
): { store: FootprintsStore; entry: FootprintEntry } {
  const { store: next, entry } = upsertFootprint(store, {
    name: cityName,
    province: provinceHint,
    status,
  });
  return { store: next, entry };
}

export function toggleWantFootprint(
  store: FootprintsStore,
  cityName: string,
  provinceHint?: string,
): { store: FootprintsStore; active: boolean } {
  const existing = store.entries.find((e) => samePlaceName(e.name, cityName));
  if (existing && existing.status === 'want') {
    return { store: removeFootprint(store, existing.id), active: false };
  }
  const { store: next } = upsertFootprint(store, {
    name: cityName,
    province: provinceHint,
    status: 'want',
  });
  return { store: next, active: true };
}

export function setFootprintPolicy(store: FootprintsStore, policy: FootprintPolicy): FootprintsStore {
  return { ...store, policy };
}

export function dismissCompletedTripPrompt(store: FootprintsStore, tripId: string): FootprintsStore {
  if (store.dismissedTripIds.includes(tripId)) return store;
  return {
    ...store,
    dismissedTripIds: [...store.dismissedTripIds, tripId].slice(-120),
  };
}

export function recordRecentRecommendations(
  store: FootprintsStore,
  cities: string[],
): FootprintsStore {
  if (!cities.length) return store;
  const now = new Date().toISOString();
  const normalizedIncoming = cities.map((c) => canonicalPlaceName(c)).filter(Boolean);
  const incomingSet = new Set(normalizedIncoming.map((c) => c.toLowerCase()));
  const kept = store.recentRecommendations.filter(
    (r) => !incomingSet.has(canonicalPlaceName(r.city).toLowerCase()),
  );
  const fresh: RecentRecommendation[] = normalizedIncoming.map((city) => ({ city, at: now }));
  return {
    ...store,
    recentRecommendations: [...fresh, ...kept].slice(0, 36),
  };
}

export type ParsedBatchItem = {
  raw: string;
  name: string;
  province: string;
  country?: string;
  lng?: number;
  lat?: number;
  spots: string[];
  recognized: boolean;
  alreadyVisited: boolean;
};

/** Parse freeform pasted city list such as "南京、上海、杭州、大理古城、沙溪、京都" */
export function parseBatchFootprintInput(
  rawText: string,
  store: FootprintsStore,
): ParsedBatchItem[] {
  const tokens = rawText
    .split(/[、,，;；。\n\r\t|\/]+/)
    .flatMap((chunk) => {
      const trimmed = chunk.trim();
      if (!trimmed) return [];
      // Split space-separated CJK city tokens like "南京 上海 杭州" while leaving English names intact
      if (/[\u4e00-\u9fa5]/.test(trimmed) && /\s+/.test(trimmed)) {
        return trimmed.split(/\s+/).filter(Boolean);
      }
      return [trimmed];
    })
    .map((t) => t.replace(/^[-•·\d.\s]+/, '').trim())
    .filter((t) => t.length >= 1 && t.length <= 30);

  const visitedSet = new Set(
    store.entries
      .filter((e) => e.status === 'visited')
      .map((e) => canonicalPlaceName(e.name).toLowerCase()),
  );

  const byKey = new Map<string, ParsedBatchItem>();
  for (const raw of tokens) {
    const resolved = resolvePlaceMeta(raw);
    const key = `${resolved.province}::${resolved.name.toLowerCase()}`;
    const existing = byKey.get(key);
    if (existing) {
      if (resolved.spotHint && !existing.spots.includes(resolved.spotHint)) {
        existing.spots.push(resolved.spotHint);
      }
      continue;
    }
    byKey.set(key, {
      raw,
      name: resolved.name,
      province: resolved.province,
      country: resolved.country,
      lng: resolved.lng,
      lat: resolved.lat,
      spots: resolved.spotHint ? [resolved.spotHint] : [],
      recognized: Boolean(resolved.place),
      alreadyVisited: visitedSet.has(canonicalPlaceName(resolved.name).toLowerCase()),
    });
  }

  return [...byKey.values()];
}

export function commitBatchFootprints(
  store: FootprintsStore,
  items: ParsedBatchItem[],
  status: FootprintStatus = 'visited',
): { store: FootprintsStore; addedCount: number; updatedCount: number } {
  let next = store;
  let addedCount = 0;
  let updatedCount = 0;
  for (const item of items) {
    const res = upsertFootprint(next, {
      name: item.name,
      province: item.province,
      country: item.country,
      status,
      spots: item.spots,
      lng: item.lng,
      lat: item.lat,
    });
    next = res.store;
    if (res.created) addedCount++;
    else updatedCount++;
  }
  return { store: next, addedCount, updatedCount };
}

export type FootprintProvinceGroup = {
  province: string;
  entries: FootprintEntry[];
};

export type FootprintStats = {
  provinceCount: number;
  cityCount: number;
  spotCount: number;
  wantCount: number;
  avoidCount: number;
  overseasCount: number;
  visitedByProvince: FootprintProvinceGroup[];
  wantByProvince: FootprintProvinceGroup[];
  provinceCounts: Record<string, number>;
};

function groupByProvince(entries: FootprintEntry[]): FootprintProvinceGroup[] {
  const map = new Map<string, FootprintEntry[]>();
  for (const entry of entries) {
    const list = map.get(entry.province) || [];
    list.push(entry);
    map.set(entry.province, list);
  }
  const orderIndex = (prov: string) => {
    if (prov === '海外') return 9999;
    const idx = PROVINCE_ORDER.indexOf(prov);
    return idx >= 0 ? idx : 5000;
  };
  return [...map.entries()]
    .sort(([a], [b]) => orderIndex(a) - orderIndex(b))
    .map(([province, list]) => ({
      province,
      entries: list,
    }));
}

export function footprintStats(store: FootprintsStore): FootprintStats {
  const visited = store.entries.filter((e) => e.status === 'visited');
  const want = store.entries.filter((e) => e.status === 'want');
  const avoid = store.entries.filter((e) => e.status === 'avoid');

  const provinceCounts: Record<string, number> = {};
  let overseasCount = 0;
  let spotCount = 0;

  for (const entry of visited) {
    spotCount += entry.spots.length;
    if (entry.province === '海外') {
      overseasCount++;
    } else {
      provinceCounts[entry.province] = (provinceCounts[entry.province] || 0) + 1;
    }
  }

  return {
    provinceCount: Object.keys(provinceCounts).length,
    cityCount: visited.length,
    spotCount,
    wantCount: want.length,
    avoidCount: avoid.length,
    overseasCount,
    visitedByProvince: groupByProvince(visited),
    wantByProvince: groupByProvince(want),
    provinceCounts,
  };
}

/** Check if a city has a footprint entry in the store. */
export function findFootprintEntry(
  store: FootprintsStore,
  cityName: string,
): FootprintEntry | undefined {
  return store.entries.find((e) => samePlaceName(e.name, cityName));
}

/** Check whether a city was recommended recently (within cooldownDays). */
function recentCooldownWeight(
  store: FootprintsStore,
  cityName: string,
  cooldownDays = 14,
  nowMs = Date.now(),
): number {
  const hit = store.recentRecommendations.find((r) => samePlaceName(r.city, cityName));
  if (!hit) return 0;
  const ageMs = nowMs - Date.parse(hit.at);
  if (Number.isNaN(ageMs) || ageMs > cooldownDays * 86400 * 1000) return 0;
  return 1;
}

/**
 * Deterministic local filter & ranker applied to BOTH AI proposals and offline gallery picks.
 * Respects: avoid, sessionRejected, visited (by policy), want boost, recent recommendation cooldown,
 * and explicit user mention override.
 */
export function filterAndRankProposals(
  proposals: DestinationProposal[],
  store: FootprintsStore,
  options?: {
    sessionRejected?: string[];
    explicitUserText?: string;
    nowMs?: number;
  },
): DestinationProposal[] {
  const rejected = options?.sessionRejected || [];
  const explicit = (options?.explicitUserText || '').trim();
  const nowMs = options?.nowMs ?? Date.now();

  const explicitlyMentioned = (city: string): boolean => {
    if (!explicit) return false;
    const canon = canonicalPlaceName(city);
    return Boolean(canon && explicit.includes(canon));
  };

  type Scored = { item: DestinationProposal; score: number; idx: number };
  const kept: Scored[] = [];
  const fallbackVisited: Scored[] = [];

  proposals.forEach((item, idx) => {
    const mentioned = explicitlyMentioned(item.city);
    const isRejected = rejected.some((r) => samePlaceName(r, item.city));
    if (isRejected && !mentioned) return;

    const fp = findFootprintEntry(store, item.city);
    if (fp?.status === 'avoid' && !mentioned) return;

    const isVisited = fp?.status === 'visited';
    const isWant = fp?.status === 'want';
    const isRevisitOk = Boolean(fp?.revisit);
    const recentlyShown = recentCooldownWeight(store, item.city, 14, nowMs);

    if (isVisited && !mentioned) {
      if (store.policy === 'explore') {
        fallbackVisited.push({ item, score: -50 - idx, idx });
        return;
      }
      if (store.policy === 'balanced' && !isRevisitOk) {
        fallbackVisited.push({ item, score: -40 - idx, idx });
        return;
      }
    }

    let score = 100 - idx;
    if (isWant) score += 24;
    if (store.policy === 'revisit' && isVisited) {
      score += isRevisitOk ? 30 : 18;
    } else if (store.policy === 'balanced' && isVisited && isRevisitOk) {
      score -= 8; // keep fresh places slightly ahead, allow revisit-tagged cities
    }
    if (recentlyShown && !mentioned) score -= 18;

    kept.push({ item, score, idx });
  });

  if (kept.length > 0) {
    return kept.sort((a, b) => b.score - a.score || a.idx - b.idx).map((s) => s.item);
  }
  // If every single proposal was filtered out (e.g. AI only returned visited places), return non-rejected/non-avoid fallback so UI never goes blank.
  return fallbackVisited.sort((a, b) => b.score - a.score).map((s) => s.item);
}

/** Build a concise, token-efficient prompt summary of the user's travel footprints for CounselingRoom AI. */
export function footprintContextForCounsel(
  store: FootprintsStore,
  sessionRejected: string[] = [],
): string {
  const visited = store.entries.filter((e) => e.status === 'visited');
  const want = store.entries.filter((e) => e.status === 'want');
  const avoid = store.entries.filter((e) => e.status === 'avoid');
  const recent = store.recentRecommendations
    .filter((r) => recentCooldownWeight(store, r.city) > 0)
    .map((r) => r.city)
    .slice(0, 10);

  if (!visited.length && !want.length && !avoid.length && !recent.length && !sessionRejected.length) {
    return '';
  }

  const lines: string[] = [];
  const meta = FOOTPRINT_POLICY_META[store.policy];
  lines.push(`足迹推荐策略：${meta.label}（${meta.desc}）。注意粒度：去过某城不等于去过整个省，去过大理仍可推荐沙溪；若用户本次明确点名某地，优先尊重本次要求。`);

  if (visited.length) {
    const revisitList = visited.filter((e) => e.revisit).map((e) => e.name);
    const otherVisited = visited.filter((e) => !e.revisit).map((e) => e.name);
    if (store.policy === 'explore') {
      lines.push(`已去过（主动推荐时避开）：${visited.map((e) => e.name).slice(0, 45).join('、')}`);
    } else if (store.policy === 'balanced') {
      if (otherVisited.length) {
        lines.push(`已去过（默认避开）：${otherVisited.slice(0, 40).join('、')}`);
      }
      if (revisitList.length) {
        lines.push(`去过且愿意重游（可穿插推荐）：${revisitList.slice(0, 15).join('、')}`);
      }
    } else {
      lines.push(`已去过（本次倾向故地重游，可结合新角落推荐）：${visited.map((e) => e.name).slice(0, 40).join('、')}`);
      if (revisitList.length) {
        lines.push(`其中特别愿意重游：${revisitList.slice(0, 15).join('、')}`);
      }
    }
  }

  if (want.length) {
    lines.push(`心愿单（条件契合时优先考虑）：${want.map((e) => e.name).slice(0, 20).join('、')}`);
  }
  if (avoid.length) {
    lines.push(`暂不考虑（务必避开）：${avoid.map((e) => e.name).slice(0, 20).join('、')}`);
  }
  if (recent.length) {
    lines.push(`近期已推荐过（尽量换新去处）：${recent.join('、')}`);
  }
  if (sessionRejected.length) {
    lines.push(`本轮已跳过（本轮勿再推荐）：${sessionRejected.slice(-12).join('、')}`);
  }

  return lines.join('\n');
}

/** Return visited status & recorded spots for a destination city (used in CityDiscoveryBoard & agent). */
export function visitedSpotsForCity(
  store: FootprintsStore,
  destination: string,
): { visited: boolean; entry?: FootprintEntry; spots: string[] } {
  const cleaned = destination.trim();
  if (!cleaned) return { visited: false, spots: [] };
  const candidates = cleaned.split(/[、,，·\s/→-]+/).filter(Boolean);
  for (const part of [cleaned, ...candidates]) {
    const entry = store.entries.find(
      (e) => e.status === 'visited' && samePlaceName(e.name, part),
    );
    if (entry) {
      return { visited: true, entry, spots: entry.spots };
    }
  }
  return { visited: false, spots: [] };
}

/** Match a CityDiscoveryBoard spot name against user's previously visited spots in that city. */
export function isSpotVisitedInCity(spotName: string, visitedSpots: string[]): boolean {
  if (!visitedSpots.length) return false;
  const target = spotName.trim().toLowerCase();
  if (!target) return false;
  return visitedSpots.some((s) => {
    const v = s.trim().toLowerCase();
    return v === target || (v.length >= 2 && (target.includes(v) || v.includes(target)));
  });
}

/** Find completed past saved trips whose destination hasn't been lit up yet (gentle light-up prompt). */
export function unlitCompletedTrips(
  trips: SavedTrip[],
  store: FootprintsStore,
  today = new Date().toLocaleDateString('sv-SE'),
): Array<{ tripId: string; title: string; destination: string; province: string; endDate: string }> {
  const dismissed = new Set(store.dismissedTripIds);
  const visitedNames = store.entries
    .filter((e) => e.status === 'visited')
    .map((e) => canonicalPlaceName(e.name).toLowerCase());
  const visitedSet = new Set(visitedNames);
  const seenDest = new Set<string>();

  const out: Array<{
    tripId: string;
    title: string;
    destination: string;
    province: string;
    endDate: string;
  }> = [];

  for (const trip of trips) {
    if (trip.kind === 'demo') continue;
    if (!trip.draft.endDate || trip.draft.endDate >= today) continue;
    if (dismissed.has(trip.id)) continue;
    const rawDest = trip.draft.destination?.trim();
    if (!rawDest) continue;
    const resolved = resolvePlaceMeta(rawDest);
    const key = canonicalPlaceName(resolved.name).toLowerCase();
    if (!key || visitedSet.has(key) || seenDest.has(key)) continue;
    seenDest.add(key);
    out.push({
      tripId: trip.id,
      title: trip.plan.title,
      destination: resolved.name,
      province: resolved.province,
      endDate: trip.draft.endDate,
    });
  }

  return out.slice(0, 3);
}

// Custom towns remain available in the saved directory, outside the administrative list.
export function provinceQuickCities(province: string, store: FootprintsStore) {
  const saved = new Map(store.entries.filter(e => e.province === province).map(e => [e.name, e]));
  return (CHINA_PROVINCE_CITIES[province] ?? []).map(city => ({
    ...city,
    entry: saved.get(city.name),
  }));
}
