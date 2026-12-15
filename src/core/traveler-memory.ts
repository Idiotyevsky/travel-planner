import { z } from 'zod';

export type CounselingStyleId = 'empathy' | 'cognitive' | 'imagery';
export type MemoryCategory = 'vibe' | 'pace' | 'dealbreaker' | 'stay' | 'food' | 'general';

export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  vibe: '偏爱气质',
  pace: '出行节奏',
  dealbreaker: '情绪底线',
  stay: '住宿偏好',
  food: '饮食口味',
  general: '内在习惯',
};

export const IDENTITY_PRESETS = [
  '职场上班族',
  '在校学生',
  '自由职业 · 可错峰',
  '带娃家长',
  '常陪父母出行',
  '退休慢游',
] as const;

export const COMPANION_PRESETS = ['常独自出门', '伴侣两人', '三两好友', '一家老小'] as const;

export const travelerProfileSchema = z.object({
  homeCity: z.string().trim().max(40).default(''),
  identity: z.string().trim().max(40).default(''),
  usualCompanion: z.string().trim().max(40).default(''),
  bio: z.string().trim().max(180).default(''),
});
export type TravelerProfile = z.infer<typeof travelerProfileSchema>;

export const memoryTraitSchema = z.object({
  id: z.string().min(1).max(80),
  category: z.enum(['vibe', 'pace', 'dealbreaker', 'stay', 'food', 'general']),
  text: z.string().trim().min(2).max(90),
  savedAt: z.string(),
  sessionId: z.string().optional(),
  source: z.enum(['auto', 'manual', 'behavior']).default('manual'),
  key: z.string().max(60).optional(),
  tier: z.enum(['hard', 'preference']).optional(),
  evidence: z.string().max(120).optional(),
  lastUsedAt: z.string().optional(),
});
export type MemoryTrait = z.infer<typeof memoryTraitSchema>;

const legacyStyleMap: Record<string, CounselingStyleId> = {
  confidant: 'empathy',
  sharp: 'cognitive',
  companion: 'imagery',
  empathy: 'empathy',
  cognitive: 'cognitive',
  imagery: 'imagery',
};

const counselingStyleSchema = z.preprocess(
  (value) => (typeof value === 'string' && legacyStyleMap[value] ? legacyStyleMap[value] : 'empathy'),
  z.enum(['empathy', 'cognitive', 'imagery']),
);

export const travelerMemorySchema = z.object({
  staySignal: z.object({ kind: z.enum(['民宿', '酒店']), tripId: z.string(), suggested: z.boolean() }).optional(),
  mode: z.enum(['auto', 'ask', 'off']).optional(),
  remember: z.boolean().optional(),
  preferredStyle: counselingStyleSchema.default('empathy'),
  preferredPersona: z.string().optional(),
  customCounselorNote: z.string().trim().max(160).default(''),
  profile: travelerProfileSchema.default({ homeCity: '', identity: '', usualCompanion: '', bio: '' }),
  traits: z.array(memoryTraitSchema).max(30).default([]),
  updatedAt: z.string().optional(),
});
export type TravelerMemory = z.infer<typeof travelerMemorySchema>;

export const proposalStripSchema = z.object({
  city: z.string().trim().min(1).max(40),
  region: z.string().trim().max(30).optional(),
  tagline: z.string().trim().min(2).max(36),
  soulNote: z.string().trim().min(6).max(160),
  honestCaveat: z.string().trim().min(4).max(110),
  transitHint: z.string().trim().max(70).optional(),
  budgetHint: z.string().trim().max(70).optional(),
  seasonFit: z.string().trim().max(70).optional(),
  highlights: z.array(z.string().trim().min(1).max(32)).max(5).optional(),
  daySketch: z.string().trim().max(150).optional(),
  suggestedPace: z.enum(['relaxed', 'balanced', 'packed']).optional(),
  suggestedInterests: z.array(z.string().trim().min(1).max(20)).max(4).optional(),
  notesHint: z.string().trim().max(140).optional(),
});
export type DestinationProposal = z.infer<typeof proposalStripSchema>;

const memoryChangeSchema = z.object({
  trait: memoryTraitSchema,
  previous: memoryTraitSchema.optional(),
  status: z.enum(['pending', 'saved', 'dismissed', 'undone']),
});
export type MemoryChange = z.infer<typeof memoryChangeSchema>;

export const counselMessageSchema = z.object({
  id: z.string().min(1).max(80),
  role: z.enum(['assistant', 'user']),
  content: z.string(),
  createdAt: z.string(),
  changes: z.array(memoryChangeSchema).optional(),
  proposals: z.array(proposalStripSchema).max(3).optional(),
});
export type CounselMessage = z.infer<typeof counselMessageSchema>;

export const travelIntentSchema = z.object({
  origin: z.string().trim().max(60).optional(),
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  endDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  days: z.number().int().min(1).max(14).optional(),
  travelers: z.number().int().min(1).max(30).optional(),
  budget: z.number().positive().max(10000000).optional(),
  budgetType: z.enum(['person', 'total']).optional(),
  transport: z.string().trim().max(40).optional(),
  constraints: z.array(z.string().trim().min(1).max(80)).max(8).optional(),
});
export type TravelIntent = z.infer<typeof travelIntentSchema>;

export const counselSessionSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(60),
  style: counselingStyleSchema.default('empathy'),
  createdAt: z.string(),
  updatedAt: z.string(),
  intent: travelIntentSchema.optional(),
  messages: z.array(counselMessageSchema).default([]),
  insights: z.array(z.string().trim().min(1).max(80)).max(8).default([]),
  gentlePrompts: z.array(z.string().trim().min(1).max(28)).max(2).default([]),
});
export type CounselSession = z.infer<typeof counselSessionSchema>;

const MEMORY_STORAGE_KEY = 'shitu:traveler-memory:v1';
const SESSIONS_STORAGE_KEY = 'shitu:counsel-sessions:v1';

const EMPTY_PROFILE: TravelerProfile = {
  homeCity: '',
  identity: '',
  usualCompanion: '',
  bio: '',
};

const DEFAULT_MEMORY: TravelerMemory = {
  preferredStyle: 'empathy',
  customCounselorNote: '',
  profile: { ...EMPTY_PROFILE },
  traits: [],
};

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadTravelerMemory(): TravelerMemory {
  const storage = getStorage();
  if (!storage) return { ...DEFAULT_MEMORY, profile: { ...EMPTY_PROFILE }, traits: [] };
  try {
    const raw = storage.getItem(MEMORY_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MEMORY, profile: { ...EMPTY_PROFILE }, traits: [] };
    const parsedRaw = JSON.parse(raw) as Record<string, unknown>;
    if (parsedRaw && !parsedRaw.preferredStyle && typeof parsedRaw.preferredPersona === 'string') {
      parsedRaw.preferredStyle = parsedRaw.preferredPersona;
    }
    const parsed = travelerMemorySchema.safeParse(parsedRaw);
    if (parsed.success) return parsed.data;
  } catch {
    // Ignore corrupt local storage and fall back cleanly.
  }
  return { ...DEFAULT_MEMORY, profile: { ...EMPTY_PROFILE }, traits: [] };
}

export function saveTravelerMemory(memory: TravelerMemory): TravelerMemory {
  const normalized: TravelerMemory = {
    mode: memory.mode,
    remember: memory.mode ? memory.mode !== 'off' : memory.remember,
    preferredStyle: memory.preferredStyle,
    customCounselorNote: (memory.customCounselorNote || '').trim().slice(0, 160),
    profile: travelerProfileSchema.parse(memory.profile || EMPTY_PROFILE),
    traits: memory.traits.slice(0, 30),
    staySignal:
      memory.mode === 'off' || memory.traits.some((t) => (t.key || preferenceKey(t.text)) === 'stay.type')
        ? undefined
        : memory.staySignal,
    updatedAt: new Date().toISOString(),
  };
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(MEMORY_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore quota errors cleanly.
    }
  }
  return normalized;
}

export function updateTravelerProfile(memory: TravelerMemory, patch: Partial<TravelerProfile>): TravelerMemory {
  return saveTravelerMemory({
    ...memory,
    profile: {
      ...(memory.profile || EMPTY_PROFILE),
      ...patch,
    },
  });
}

export function updateCounselorPreference(
  memory: TravelerMemory,
  patch: { preferredStyle?: CounselingStyleId; customCounselorNote?: string },
): TravelerMemory {
  return saveTravelerMemory({
    ...memory,
    ...(patch.preferredStyle ? { preferredStyle: patch.preferredStyle } : {}),
    ...(patch.customCounselorNote !== undefined ? { customCounselorNote: patch.customCounselorNote } : {}),
  });
}

export function hasProfileInfo(memory: TravelerMemory): boolean {
  const p = memory.profile;
  if (!p) return false;
  return Boolean(p.homeCity.trim() || p.identity.trim() || p.usualCompanion.trim() || p.bio.trim());
}

export function profileSummaryLine(profile?: TravelerProfile): string {
  if (!profile) return '';
  return [profile.homeCity, profile.identity, profile.usualCompanion]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' · ');
}

export function memoryMode(memory: TravelerMemory) {
  return memory.mode ?? (memory.remember === false ? 'off' : 'ask');
}

// Only mutually exclusive dimensions share a key. Distinct food restrictions must coexist.
export function preferenceKey(text: string): string | undefined {
  if (/不吃辣|忌辣|嗜辣|爱吃辣/.test(text)) return 'food.spice';
  if (/早起|晚起|早出门|晚出门|出发时间/.test(text)) return 'pace.startTime';
  if (/慢节奏|慢旅行|慢游|行程宽松|紧凑|特种兵|赶景点/.test(text)) return 'pace.density';
  if (/安静|隔音/.test(text) && /酒店|住宿|房|住处|民宿/.test(text)) return 'stay.quiet';
  if (/酒店|民宿|客栈/.test(text) && !/不住|拒绝|不能|不要|不喜欢|电梯|早餐|独卫|卫浴|禁烟|地铁/.test(text))
    return 'stay.type';
  if (/高铁|飞机|自驾|公共交通/.test(text) && !/拒绝|不坐|不喜欢/.test(text)) return 'transport.priority';
  if (/人多|拥挤|人挤人/.test(text)) return 'attraction.crowds';
  if (/海边|海滨|海岸/.test(text)) return 'vibe.coast';
  return undefined;
}

export function traitMatch(traits: MemoryTrait[], text: string) {
  const key = preferenceKey(text);
  return traits.find(
    (t) =>
      t.text.trim().toLowerCase() === text.trim().toLowerCase() ||
      (key && key === (t.key || preferenceKey(t.text))),
  );
}

export function addMemoryTrait(
  memory: TravelerMemory,
  input: {
    category: MemoryCategory;
    text: string;
    source?: MemoryTrait['source'];
    sessionId?: string;
    tier?: MemoryTrait['tier'];
  },
): TravelerMemory {
  const trimmed = input.text.trim().slice(0, 90);
  if (trimmed.length < 2) return memory;
  const previous = traitMatch(memory.traits, trimmed);
  if (previous?.text === trimmed || (!previous && memory.traits.length >= 30)) return memory;
  const next: TravelerMemory = {
    ...memory,
    traits: [
      {
        id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        category: input.category,
        text: trimmed,
        savedAt: new Date().toISOString(),
        key: preferenceKey(trimmed),
        tier: input.tier || 'preference',
        evidence: input.source === 'behavior' ? '两次住宿选择' : input.sessionId ? '心旅室' : '手动添加',
        sessionId: input.sessionId,
        source: input.source || 'manual',
      },
      ...memory.traits.filter((t) => t !== previous),
    ].slice(0, 30),
  };
  return saveTravelerMemory(next);
}

export function mergeAutoMemoryTraits(
  memory: TravelerMemory,
  traits: Array<{ category: MemoryCategory; text: string }>,
): TravelerMemory {
  let next = memory;
  for (const trait of traits) {
    next = addMemoryTrait(next, { ...trait, source: 'auto' });
  }
  return next;
}

export function removeMemoryTrait(memory: TravelerMemory, id: string): TravelerMemory {
  return saveTravelerMemory({
    ...memory,
    traits: memory.traits.filter((item) => item.id !== id),
  });
}

export function clearTravelerMemory(): TravelerMemory {
  const storage = getStorage();
  if (storage) {
    try {
      storage.removeItem(MEMORY_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
  return { ...DEFAULT_MEMORY, profile: { ...EMPTY_PROFILE }, traits: [] };
}

/** Format saved identity profile + long-term traveler traits as concise context for advisors & discovery agents. */
export function memoryToPromptContext(memory: TravelerMemory): string {
  if (memoryMode(memory) === 'off') return '';
  const lines: string[] = [];
  const p = memory.profile;
  if (p) {
    if (p.homeCity) lines.push(`常驻城市：${p.homeCity}`);
    if (p.identity) lines.push(`当前身份与生活状态：${p.identity}`);
    if (p.usualCompanion) lines.push(`常见同行方式：${p.usualCompanion}`);
    if (p.bio) lines.push(`个人底色自述：${p.bio}`);
  }
  if (memoryMode(memory) !== 'off' && memory.traits.length) {
    lines.push('过往沉淀的长期个人画像：');
    for (const t of memory.traits) {
      lines.push(`- [${MEMORY_CATEGORY_LABELS[t.category]}] ${t.text}`);
    }
  }
  return lines.join('\n');
}

/* ==========================================================================
   MULTI-SESSION COUNSELING ARCHIVE (LOCAL PERSISTENCE)
   ========================================================================== */

export function loadCounselSessions(): CounselSession[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(SESSIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = z.array(counselSessionSchema).safeParse(JSON.parse(raw));
    if (parsed.success) {
      return parsed.data.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
  } catch {
    // Ignore corrupt sessions archive.
  }
  return [];
}

export function saveCounselSessions(sessions: CounselSession[]): CounselSession[] {
  const trimmed = [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 40);
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
      // Ignore quota errors.
    }
  }
  return trimmed;
}

export function createNewCounselSession(style: CounselingStyleId): CounselSession {
  const now = new Date();
  const dateLabel = `${now.getMonth() + 1}月${now.getDate()}日`;
  const iso = now.toISOString();
  return {
    id: `session-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: `${dateLabel} · 新对话`,
    style,
    createdAt: iso,
    updatedAt: iso,
    messages: [],
    insights: [],
    gentlePrompts: [],
  };
}

export function upsertCounselSession(sessions: CounselSession[], session: CounselSession): CounselSession[] {
  const idx = sessions.findIndex((item) => item.id === session.id);
  const next =
    idx >= 0 ? sessions.map((item) => (item.id === session.id ? session : item)) : [session, ...sessions];
  return saveCounselSessions(next);
}

export function deleteCounselSession(sessions: CounselSession[], id: string): CounselSession[] {
  return saveCounselSessions(sessions.filter((item) => item.id !== id));
}
