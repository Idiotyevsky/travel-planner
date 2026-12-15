import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from 'typebox';
import { z } from 'zod';
import { request } from '../platform/bridge';
import { runPiToolLoop } from './agent-harness';
import { cleanTravelProse } from './editorial-polish';
import { editorialVoicePrompt } from './editorial-voice';
import { observedImages } from './media';
import { canUseLlm } from './providers';
import { preferenceContext } from './travel-preferences';
import { loadFootprints, visitedSpotsForCity } from './travel-footprints';
import { totalBudget, tripDates } from './validation';
import type { Place, Settings, TripDraft } from './types';

export type SpotCategory = 'classic' | 'hidden' | 'food' | 'stroll';
export type SpotPickState = 'must' | 'maybe' | 'drop';

export const SPOT_CATEGORY_LABELS: Record<SpotCategory, string> = {
  classic: '核心经典',
  hidden: '宝藏小众',
  food: '地道风味',
  stroll: '慢逛街区',
};

export const discoverySpotSchema = z.object({
  id: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(60),
  category: z.enum(['classic', 'hidden', 'food', 'stroll']),
  area: z.string().trim().min(1).max(40),
  duration: z.string().trim().min(1).max(30),
  honestTake: z.string().trim().min(4).max(160),
  pitfallTip: z.string().trim().max(140).optional(),
  defaultPick: z.enum(['must', 'maybe']).default('maybe'),
  custom: z.boolean().optional(),
});
export type DiscoverySpot = z.infer<typeof discoverySpotSchema>;

export const stayAreaOptionSchema = z.object({
  id: z.string().trim().min(1).max(60),
  name: z.string().trim().min(2).max(50),
  vibe: z.string().trim().min(4).max(120),
  commuteSummary: z.string().trim().min(4).max(140),
  priceBand: z.string().trim().min(2).max(60),
  bestFor: z.string().trim().min(2).max(80),
  caveat: z.string().trim().min(4).max(140),
  recommended: z.boolean().optional(),
});
export type StayAreaOption = z.infer<typeof stayAreaOptionSchema>;

export const cityDiscoverySchema = z.object({
  city: z.string().trim().min(1).max(60),
  headline: z.string().trim().min(4).max(80),
  intro: z.string().trim().min(6).max(200),
  spots: z.array(discoverySpotSchema).min(6).max(20),
  stayAreas: z.array(stayAreaOptionSchema).min(2).max(4),
});
export type CityDiscoveryBoardData = z.infer<typeof cityDiscoverySchema>;

const spotTypeBox = Type.Object({
  id: Type.String({ description: '简短唯一标识（如 spot-1）' }),
  name: Type.String({ description: '单一、清晰、有代表性的真实地标、街区或名店名称（2-10字）。严禁带括号注释、严禁斜杠并列、严禁泛称（正确如：拙政园、同得兴面馆、十全街；错误如：老字号苏式面馆（裕兴记/同得兴等）、平江路主街及旁巷）' }),
  category: Type.Union([
    Type.Literal('classic'),
    Type.Literal('hidden'),
    Type.Literal('food'),
    Type.Literal('stroll'),
  ], { description: 'classic=核心经典, hidden=宝藏小众, food=地道风味, stroll=慢逛街区' }),
  area: Type.String({ description: '所属片区或城区（如 姑苏老城北段、金鸡湖畔、西湖北线），便于地理聚类' }),
  duration: Type.String({ description: '建议真实游玩或用餐时长（如 1.5-2小时、45分钟、傍晚1小时）' }),
  honestTake: Type.String({ description: '一句话大实话评价：真正值得看/吃什么，拒绝旅游局套话（18-65字）' }),
  pitfallTip: Type.Optional(Type.String({ description: '真实避坑或平替建议（如 周一闭馆、下午排队1小时建议早去、商业化偏重可拐进旁巷）' })),
  defaultPick: Type.Union([Type.Literal('must'), Type.Literal('maybe')], { description: '推荐默认勾选为 must（约3-5个最核心）或 maybe（其余候选）' }),
});

const discoveryParams = Type.Object({
  city: Type.String({ description: '主要目的地城市名称' }),
  headline: Type.String({ description: '8-22字凝练主题标题' }),
  intro: Type.String({ description: '30-80字城市空间格局一句话导览（帮用户看懂景点怎么分布、为什么这样选片区）' }),
  spots: Type.Array(spotTypeBox, { minItems: 6, maxItems: 20, description: '12-16 个覆盖四大分类的精选点菜清单' }),
  stayAreas: Type.Array(
    Type.Object({
      id: Type.String({ description: '唯一标识（如 area-1）' }),
      name: Type.String({ description: '具体可落脚的片区或商圈名（如 观前/平江北段、南门/网师园片区）' }),
      vibe: Type.String({ description: '一句话片区氛围定调' }),
      commuteSummary: Type.String({ description: '到核心景点与车站的真实通勤便利度' }),
      priceBand: Type.String({ description: '大致常规每晚价位区间（如 约 ¥350–650/晚）' }),
      bestFor: Type.String({ description: '最适合哪类旅行者' }),
      caveat: Type.String({ description: '必须写 1 条真实短板或避坑（如 老房隔音一般、周末堵车、离老城稍远）' }),
      recommended: Type.Optional(Type.Boolean({ description: '综合最顺路且匹配预算的首推片区标 true（仅1个）' })),
    }),
    { minItems: 2, maxItems: 4, description: '2-3 个有明显差异的推荐落脚住宿片区对比' },
  ),
});

const moreSpotsParams = Type.Object({
  spots: Type.Array(spotTypeBox, { minItems: 1, maxItems: 8, description: '4-6 个全新的、不与已有清单重复的小众去处、地道风味或慢逛街区' }),
});

/** Normalize spot titles to crisp, iconic single names without parenthetical clutter or slash lists. */
export function cleanSpotName(raw: string): string {
  let name = raw.trim();
  const withoutParens = name.replace(/[（(][^）)]*[）)]/g, '').trim();
  if (withoutParens.length >= 2) name = withoutParens;
  if (/[\/／|]/.test(name)) {
    const first = name.split(/[\/／|]/)[0]?.trim();
    if (first && first.length >= 2) name = first;
  }
  const trimmedSuffix = name
    .replace(/主街及.*$/, '')
    .replace(/及(?:周边|旁巷|附近|一带).*$/, '')
    .replace(/(?:等|一带)$/, '')
    .trim();
  if (trimmedSuffix.length >= 2) name = trimmedSuffix;
  return name || raw.trim();
}

function cleanSpot(spot: DiscoverySpot): DiscoverySpot {
  return {
    ...spot,
    name: cleanSpotName(spot.name),
    honestTake: cleanTravelProse(spot.honestTake) || spot.honestTake,
    ...(spot.pitfallTip ? { pitfallTip: cleanTravelProse(spot.pitfallTip) } : {}),
  };
}

function cleanDiscovery(raw: CityDiscoveryBoardData): CityDiscoveryBoardData {
  const seen = new Set<string>();
  const spots: DiscoverySpot[] = [];
  for (const spot of raw.spots) {
    const key = spot.name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    spots.push(cleanSpot(spot));
  }
  return {
    ...raw,
    headline: cleanTravelProse(raw.headline) || raw.headline,
    intro: cleanTravelProse(raw.intro) || raw.intro,
    spots,
    stayAreas: raw.stayAreas.map(area => ({
      ...area,
      vibe: cleanTravelProse(area.vibe) || area.vibe,
      commuteSummary: cleanTravelProse(area.commuteSummary) || area.commuteSummary,
      caveat: cleanTravelProse(area.caveat) || area.caveat,
    })),
  };
}

/**
 * Generate the "pick dishes first, then arrange the table" city discovery board
 * plus 2–3 accommodation neighborhood comparisons (Pi Agent on `fast` slot).
 */
export async function generateCityDiscovery(
  draft: TripDraft,
  settings: Settings,
  signal: AbortSignal,
): Promise<CityDiscoveryBoardData> {
  if (!canUseLlm(settings, 'fast')) throw new Error('请先在「设置」中配置模型连接');
  const dates = tripDates(draft);
  const nights = Math.max(0, dates.length - 1);
  let accepted: CityDiscoveryBoardData | undefined;

  const submitTool: AgentTool<typeof discoveryParams> = {
    name: 'submit_city_discovery',
    label: '提交城市点菜台与落脚片区',
    description: '提交 12-16 个分类候选去处（附大实话评价与避坑提示）以及 2-3 个推荐落脚住宿片区对比。',
    parameters: discoveryParams,
    execute: async (_id, params) => {
      accepted = cleanDiscovery(cityDiscoverySchema.parse(params));
      return {
        content: [{ type: 'text', text: JSON.stringify({ accepted: true, spots: accepted.spots.length, stayAreas: accepted.stayAreas.length }) }],
        details: { spots: accepted.spots.length, stayAreas: accepted.stayAreas.length },
        terminate: true,
      };
    },
  };

  const mustList = draft.mustVisit.trim();
  const memoryContext = preferenceContext(draft);
  const cityVisit = visitedSpotsForCity(loadFootprints(), draft.destination);
  const revisitHint = cityVisit.visited
    ? cityVisit.spots.length
      ? `用户曾去过这座城，已逛过：${cityVisit.spots.slice(0, 20).join('、')}。本次规划优先补充尚未去过的宝藏小众、在地风味和慢逛街巷（用户已填必去除外）。`
      : `用户曾去过这座城，本次重游请多挖掘不同于常规打卡的新鲜角落与小众体验。`
    : '';
  await runPiToolLoop({
    settings,
    slot: 'fast',
    signal,
    stage: 'city-discovery',
    title: '生成城市点菜台与落脚片区',
    maxRounds: 2,
    maxCalls: 2,
    maxTokens: 3800,
    maxElapsedMs: 45000,
    forceToolName: 'submit_city_discovery',
    systemPrompt: `你是「拾途」的在地旅行策展人，负责在正式排行程前，先给旅行者摆出一桌清晰诚实的「城市点菜台 + 落脚住宿片区对比」。

${editorialVoicePrompt}
${memoryContext ? `\n【旅行偏好】\n${memoryContext}\n` : ''}${revisitHint ? `\n【历史足迹】\n${revisitHint}\n` : ''}

要求：
1. **点菜清单（12–16 个）**：均衡覆盖四类——核心经典（classic 4–5个）、宝藏小众（hidden 3–4个）、地道风味（food 3–4个）、慢逛街区（stroll 2–3个）。
2. **菜名必须极简、具体、有代表性（铁律）**：
   - 每个 \`name\` 必须是**单一真实地标、街区或公认代表名店名**（2–10字），一眼看懂是什么。
   - **严禁括号注释、严禁斜杠/顿号并列、严禁泛称**！例如写「同得兴面馆」「哑巴生煎」「平江路」「琵琶语评弹馆」「十全街」，绝不写「老字号苏式面馆（裕兴记/同得兴等）」「老城区评弹茶馆」「十全街（精品咖啡与买手店）」「平江路主街及大儒巷等旁巷」。补充说明全部写进 \`honestTake\`。
3. **必须说大实话**：每项都要写清 **honestTake（真实看点）** 和 **pitfallTip（排队/闭馆日/商业化程度/平替去处等避坑提示）**，彻底摒弃官话套话。
4. **地理聚类清晰（控制在 3–5 个大片区）**：同一大区域的景点务必合并使用完全一致的 \`area\` 名称（如「东北园林与平江老城」「山塘与城西片区」「十全街与城南老城」「金鸡湖东岸」），整份清单只分 3–5 个清晰片区，不要拆出 8–10 个零碎小片区。
5. **尊重用户已填必去**：若用户已填「必去地点」（${mustList || '无'}），请务必包含进列表并将 \`defaultPick\` 标为 \`must\`；其余推荐 2–4 个最核心的点为 \`must\`，其余为 \`maybe\`。
6. **落脚片区对比（2–3 个）**：结合游玩天数（${dates.length || '待定'} 天、约 ${nights} 晚）、预算（总预算 ${totalBudget(draft)} 元${draft.hotelNightlyBudget ? `，住宿预期 ${draft.hotelNightlyBudget} 元/间/晚` : ''}）和同行情况（${draft.companions}），给出 2–3 个差异清晰的片区（如老城核心 vs 地铁安静区 vs 景致度假区），每个片区必须写 1 条真实短板 \`caveat\`。
7. 仅通过 submit_city_discovery 提交。`,
    userPrompt: `请为以下旅行计划生成城市点菜台与落脚片区对比：\n${JSON.stringify({
      origin: draft.origin,
      destination: draft.destination,
      waypoints: draft.waypoints,
      dates: dates.length ? `${draft.startDate} 至 ${draft.endDate}（${dates.length}天）` : '未指定',
      travelers: draft.travelers,
      companions: draft.companions,
      budget: totalBudget(draft),
      hotel: draft.hotel,
      hotelNightlyBudget: draft.hotelNightlyBudget,
      pace: draft.pace,
      interests: draft.interests,
      mustVisit: draft.mustVisit,
      diet: draft.diet,
      notes: draft.notes,
    })}`,
    tools: [submitTool],
  });

  if (!accepted) throw new Error('城市点菜台生成未返回有效内容，请重试。');
  return accepted;
}

/** Fetch 4–6 additional non-duplicate hidden gems / local eats / strolls for the discovery board. */
export async function fetchMoreHiddenSpots(
  draft: TripDraft,
  existingNames: string[],
  settings: Settings,
  signal: AbortSignal,
): Promise<DiscoverySpot[]> {
  if (!canUseLlm(settings, 'fast')) throw new Error('请先在「设置」中配置模型连接');
  let added: DiscoverySpot[] = [];

  const submitTool: AgentTool<typeof moreSpotsParams> = {
    name: 'submit_more_spots',
    label: '补充一批小众推荐',
    description: '补充 4-6 个不与现有列表重复的小众景点、地道风味或慢逛街区。',
    parameters: moreSpotsParams,
    execute: async (_id, params) => {
      const parsed = z.object({ spots: z.array(discoverySpotSchema).min(1).max(8) }).parse(params);
      const existing = new Set(existingNames.map(n => n.trim().toLowerCase()));
      added = parsed.spots
        .filter(item => !existing.has(item.name.trim().toLowerCase()))
        .map(item => cleanSpot({ ...item, defaultPick: 'maybe' }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ added: added.length }) }],
        details: { added: added.length },
        terminate: true,
      };
    },
  };

  await runPiToolLoop({
    settings,
    slot: 'fast',
    signal,
    stage: 'city-discovery-more',
    title: '补充小众去处',
    maxRounds: 2,
    maxCalls: 2,
    maxTokens: 1800,
    maxElapsedMs: 30000,
    forceToolName: 'submit_more_spots',
    systemPrompt: `你是「拾途」的在地策展人。请为「${draft.destination}」再补充 4–6 个**更小众、人更少、更有本地烟火气**的去处（偏 hidden / food / stroll），绝不能与已有列表重复，同样坚持大实话评价与避坑提示。每个菜名必须是单一具体、有代表性的真实地名或名店名（2-10字，严禁括号注释、斜杠并列或泛称）。仅通过 submit_more_spots 提交。`,
    userPrompt: `${preferenceContext(draft)}\n目的地：${draft.destination}\n兴趣偏好：${draft.interests.join('、') || '不限'}\n已有地点（请全部避开，不可重复）：${existingNames.join('、')}`,
    tools: [submitTool],
  });

  if (!added.length) throw new Error('暂时没有找到更多不重复的推荐，你可以直接手动添加心仪地点。');
  return added;
}

const amapPoiRowSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  location: z.string().optional(),
  address: z.union([z.string(), z.array(z.string())]).optional(),
  cityname: z.string().optional(),
  adname: z.string().optional(),
  type: z.string().optional(),
  adcode: z.string().optional(),
});

function parseFirstAmapPlace(raw: unknown): Place | null {
  const parsed = z.object({ pois: z.array(amapPoiRowSchema).optional() }).safeParse(raw);
  if (!parsed.success || !parsed.data.pois?.length) return null;
  for (const poi of parsed.data.pois) {
    if (!poi.location || !poi.location.includes(',')) continue;
    const [lngStr, latStr] = poi.location.split(',');
    const longitude = Number(lngStr);
    const latitude = Number(latStr);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) continue;
    const address = Array.isArray(poi.address) ? poi.address.join(' ') : (poi.address || '');
    return {
      id: poi.id || `${longitude},${latitude}`,
      name: poi.name,
      longitude,
      latitude,
      address,
      provider: 'amap',
      coordinateSystem: 'gcj02',
      precision: 'poi',
      city: poi.cityname,
      district: poi.adname,
      type: poi.type,
      adcode: poi.adcode,
    };
  }
  return null;
}

/**
 * Quietly resolve Amap coordinates for discovery spots and stay areas in bounded batches
 * so users with Amap configured can immediately visualize geographic clusters on a mini map.
 */
export async function locateDiscoveryPlaces(
  city: string,
  spots: DiscoverySpot[],
  stayAreas: StayAreaOption[],
  settings: Settings,
  signal: AbortSignal,
  onProgress?: (located: Record<string, Place>) => void,
): Promise<Record<string, Place>> {
  if (!settings.hasAmapKey || !city.trim()) return {};
  const tasks: Array<{ key: string; keywords: string }> = [
    ...stayAreas.map(area => ({ key: `area:${area.id}`, keywords: area.name })),
    ...spots.map(spot => ({ key: `spot:${spot.id}`, keywords: spot.name })),
  ];
  const located: Record<string, Place> = {};
  const batchSize = 3;

  for (let i = 0; i < tasks.length; i += batchSize) {
    if (signal.aborted) break;
    const batch = tasks.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async task => {
        if (signal.aborted) return;
        try {
          const res = await request('amap_poi', { keywords: task.keywords, city });
          const place = parseFirstAmapPlace(res);
          if (place) located[task.key] = place;
        } catch {
          // Graceful degradation: unlocated spots still display cleanly in area cards.
        }
      }),
    );
    if (!signal.aborted && onProgress && Object.keys(located).length) {
      onProgress({ ...located });
    }
  }
  return located;
}

export type SpotPhoto = {
  url: string;
  caption?: string;
  dataUrl?: string;
};

export type SpotWebNote = {
  title: string;
  source: string;
  excerpt: string;
  url: string;
};

export type SpotDetail = {
  spotId: string;
  city: string;
  name: string;
  tagline: string;
  story: string;
  bestTime: string;
  howToEnjoy: string;
  costHint: string;
  address?: string;
  rating?: string;
  communityPraise: string[];
  communityWarnings: string[];
  photos: SpotPhoto[];
  notes: SpotWebNote[];
  fetchedAt: string;
};

const spotDetailDossierParams = Type.Object({
  tagline: Type.String({ description: '8-22字杂志风副标题，凝练点出气质或招牌特色' }),
  story: Type.String({ description: '60-140字生动细腻的编辑介绍：为什么这个地方值得停下脚步、氛围与特色是什么，拒绝百科腔与官话' }),
  bestTime: Type.String({ description: '最佳到访时段、光线或季节建议（15-45字）' }),
  howToEnjoy: Type.String({ description: '具体怎么玩最顺 / 吃什么招牌 / 动线小技巧（25-80字）' }),
  costHint: Type.String({ description: '门票、人均消费与是否需提前预约的实用说明（12-50字）' }),
  communityPraise: Type.Array(Type.String(), { minItems: 2, maxItems: 3, description: '2-3条真实旅行者常夸的亮点（每条12-38字）' }),
  communityWarnings: Type.Array(Type.String(), { minItems: 1, maxItems: 3, description: '1-3条真实劝退点或避坑提醒（每条12-40字）' }),
});

const spotDetailDossierSchema = z.object({
  tagline: z.string().trim().min(2).max(80),
  story: z.string().trim().min(10).max(360),
  bestTime: z.string().trim().min(2).max(120),
  howToEnjoy: z.string().trim().min(4).max(200),
  costHint: z.string().trim().min(2).max(120),
  communityPraise: z.array(z.string().trim().min(2).max(120)).min(1).max(4),
  communityWarnings: z.array(z.string().trim().min(2).max(120)).min(1).max(4),
});

const amapRichPoiSchema = z.object({
  name: z.string(),
  address: z.union([z.string(), z.array(z.string())]).optional(),
  biz_ext: z.object({
    rating: z.union([z.string(), z.array(z.unknown())]).optional(),
    cost: z.union([z.string(), z.array(z.unknown())]).optional(),
    open_time: z.union([z.string(), z.array(z.unknown())]).optional(),
  }).optional(),
  photos: z.array(z.object({
    title: z.union([z.string(), z.array(z.unknown())]).optional(),
    url: z.string().optional(),
  })).optional(),
});

function pickScalarString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed && trimmed !== '[]' ? trimmed : undefined;
  }
  return undefined;
}

function sourceLabelFromUrl(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host.includes('xiaohongshu.com')) return '小红书';
    if (host.includes('mafengwo.cn')) return '马蜂窝';
    if (host.includes('zhihu.com')) return '知乎';
    if (host.includes('ctrip.com')) return '携程';
    if (host.includes('dianping.com')) return '大众点评';
    if (host.includes('douban.com')) return '豆瓣';
    if (host.includes('baidu.com')) return '百度';
    if (host.includes('qq.com')) return '微信文章';
    return host.replace(/^www\./, '');
  } catch {
    return '网页攻略';
  }
}

async function fetchAmapRichInfo(
  city: string,
  spotName: string,
  signal: AbortSignal,
): Promise<{ address?: string; rating?: string; cost?: string; photos: SpotPhoto[] }> {
  try {
    const res = await request('amap_poi', { keywords: spotName, city, extensions: 'all' }, signal);
    const parsed = z.object({ pois: z.array(amapRichPoiSchema).optional() }).safeParse(res);
    const poi = parsed.success ? parsed.data.pois?.[0] : undefined;
    if (!poi) return { photos: [] };
    const address = Array.isArray(poi.address) ? poi.address.join(' ').trim() : pickScalarString(poi.address);
    const rating = pickScalarString(poi.biz_ext?.rating);
    const cost = pickScalarString(poi.biz_ext?.cost);
    const rawPhotos = (poi.photos || [])
      .filter(p => typeof p.url === 'string' && /^https?:\/\//i.test(p.url))
      .slice(0, 4)
      .map(p => ({
        url: p.url!,
        caption: pickScalarString(p.title),
      }));

    const observedAt = new Date().toISOString();
    const photos: SpotPhoto[] = await Promise.all(
      rawPhotos.map(async photo => {
        try {
          const loaded = await request(
            'load_image',
            { url: photo.url, sourceUrl: 'https://ditu.amap.com/', observedAt },
            signal,
          );
          const dataUrl = z.object({ dataUrl: z.string().startsWith('data:image/') }).safeParse(loaded);
          return dataUrl.success ? { ...photo, dataUrl: dataUrl.data.dataUrl } : photo;
        } catch {
          return photo;
        }
      }),
    );

    return { address, rating, cost, photos };
  } catch {
    return { photos: [] };
  }
}

async function fetchSpotWebNotes(
  city: string,
  spotName: string,
  signal: AbortSignal,
): Promise<SpotWebNote[]> {
  try {
    const query = `${city} ${spotName} 攻略 避坑 体验`.slice(0, 120);
    const res = await request('search', { query, count: 6, need_content: false }, signal);
    const parsed = z.object({
      results: z.array(z.object({
        title: z.string(),
        url: z.string(),
        summary: z.string().nullish(),
        snippet: z.string().nullish(),
      })).optional(),
    }).safeParse(res);
    if (!parsed.success || !parsed.data.results?.length) return [];
    const seen = new Set<string>();
    const notes: SpotWebNote[] = [];
    for (const item of parsed.data.results) {
      if (!/^https?:\/\//i.test(item.url) || seen.has(item.url)) continue;
      seen.add(item.url);
      const excerpt = (item.summary || item.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 180);
      if (!excerpt && !item.title.trim()) continue;
      notes.push({
        title: item.title.trim().slice(0, 80) || spotName,
        source: sourceLabelFromUrl(item.url),
        excerpt: excerpt || '点击查看原文攻略与最新实况。',
        url: item.url,
      });
      if (notes.length >= 4) break;
    }
    return notes;
  } catch {
    return [];
  }
}

async function loadPhotosViaProxy(rawPhotos: SpotPhoto[], sourceUrl: string, signal: AbortSignal): Promise<SpotPhoto[]> {
  const observedAt = new Date().toISOString();
  const loaded: Array<SpotPhoto | null> = await Promise.all(
    rawPhotos.slice(0, 4).map(async (photo): Promise<SpotPhoto | null> => {
      try {
        const res = await request(
          'load_image',
          { url: photo.url, sourceUrl, observedAt },
          signal,
        );
        const dataUrl = z.object({ dataUrl: z.string().startsWith('data:image/') }).safeParse(res);
        return dataUrl.success ? { ...photo, dataUrl: dataUrl.data.dataUrl } : null;
      } catch {
        return null;
      }
    }),
  );
  return loaded.filter((p): p is SpotPhoto => p !== null);
}

async function fetchWebFallbackPhotos(notes: SpotWebNote[], signal: AbortSignal): Promise<SpotPhoto[]> {
  for (const note of notes.slice(0, 2)) {
    if (signal.aborted) break;
    try {
      const page = await request('read_page', { url: note.url }, signal);
      const parsed = z.object({ blocked: z.boolean().optional(), images: z.unknown().optional() }).safeParse(page);
      if (!parsed.success || parsed.data.blocked) continue;
      const imgs = observedImages(parsed.data.images).slice(0, 4);
      if (!imgs.length) continue;
      const proxied = await loadPhotosViaProxy(
        imgs.map(img => ({ url: img.url, caption: img.caption || note.source })),
        note.url,
        signal,
      );
      if (proxied.length) return proxied;
    } catch {
      // Try next note
    }
  }
  return [];
}

/**
 * Lazy-load a rich magazine-style dossier for a single discovery spot:
 * combines real Amap POI photos/rating/cost, live web search community notes,
 * web-page real photo fallback, and an editorial AI synthesis on the `fast` slot.
 */
export async function fetchSpotDetail(
  city: string,
  spot: DiscoverySpot,
  settings: Settings | undefined,
  signal: AbortSignal,
): Promise<SpotDetail> {
  const emptyAmap: { address?: string; rating?: string; cost?: string; photos: SpotPhoto[] } = { photos: [] };
  const [amapInfo, webNotes] = await Promise.all([
    settings?.hasAmapKey ? fetchAmapRichInfo(city, spot.name, signal) : Promise.resolve(emptyAmap),
    settings?.searchEnabled ? fetchSpotWebNotes(city, spot.name, signal) : Promise.resolve([] as SpotWebNote[]),
  ]);

  const fallbackPhotosPromise: Promise<SpotPhoto[]> =
    !amapInfo.photos.length && webNotes.length && settings?.searchEnabled && !signal.aborted
      ? fetchWebFallbackPhotos(webNotes, signal)
      : Promise.resolve([]);

  let dossier: z.infer<typeof spotDetailDossierSchema> | undefined;
  const llmPromise = (async () => {
    if (!settings || !canUseLlm(settings, 'fast') || signal.aborted) return;
    try {
      const submitTool: AgentTool<typeof spotDetailDossierParams> = {
        name: 'submit_spot_detail',
        label: '提交地点图文手账',
        description: '提交该地点的杂志风编辑介绍、最佳玩法、费用提示与真实口碑提炼。',
        parameters: spotDetailDossierParams,
        execute: async (_id, params) => {
          dossier = spotDetailDossierSchema.parse(params);
          return {
            content: [{ type: 'text', text: JSON.stringify({ accepted: true }) }],
            details: { accepted: true },
            terminate: true,
          };
        },
      };

      const notesContext = webNotes.length
        ? webNotes.map((n, i) => `${i + 1}. [${n.source}] ${n.title}：${n.excerpt}`).join('\n')
        : '暂无联网摘要，请结合你对该地点的真实了解诚实撰写，不编造具体临时活动。';

      await runPiToolLoop({
        settings,
        slot: 'fast',
        signal,
        stage: 'city-discovery-detail',
        title: `展开「${spot.name}」图文详情`,
        maxRounds: 2,
        maxCalls: 2,
        maxTokens: 1600,
        maxElapsedMs: 28000,
        forceToolName: 'submit_spot_detail',
        systemPrompt: `你是「拾途」的旅行杂志编辑，正在为点菜台里的一个具体去处撰写一页「图文手账 + 真实口碑卡」。
${editorialVoicePrompt}
要求：
1. 语言凝练有画面感，说人话、说大实话，绝不写旅游局官话。
2. 如果提供了联网攻略摘要，优先从中提炼「大家都在夸」和「真实劝退/避坑」，不要编造未提及的促销或临时闭馆。
3. 仅通过 submit_spot_detail 提交。`,
        userPrompt: `城市：${city}
地点：${spot.name}（${SPOT_CATEGORY_LABELS[spot.category]} · ${spot.area} · 建议 ${spot.duration}）
已有简评：${spot.honestTake}${spot.pitfallTip ? `\n已有避坑：${spot.pitfallTip}` : ''}${amapInfo.address ? `\n高德地址：${amapInfo.address}` : ''}${amapInfo.rating ? `\n高德评分：${amapInfo.rating}` : ''}${amapInfo.cost ? `\n参考人均/门票：¥${amapInfo.cost}` : ''}

联网攻略与游记线索：
${notesContext}`,
        tools: [submitTool],
      });
    } catch {
      // Graceful fallback below if LLM times out or fails
    }
  })();

  const [fallbackPhotos] = await Promise.all([fallbackPhotosPromise, llmPromise]);
  const photos = amapInfo.photos.length ? amapInfo.photos : fallbackPhotos;

  return {
    spotId: spot.id,
    city,
    name: spot.name,
    tagline: cleanTravelProse(dossier?.tagline || '') || `${spot.area} · ${SPOT_CATEGORY_LABELS[spot.category]}`,
    story: cleanTravelProse(dossier?.story || '') || spot.honestTake,
    bestTime: cleanTravelProse(dossier?.bestTime || '') || `建议预留 ${spot.duration}，尽量避开正午与周末高峰时段。`,
    howToEnjoy: cleanTravelProse(dossier?.howToEnjoy || '') || spot.honestTake,
    costHint: cleanTravelProse(dossier?.costHint || '') || (amapInfo.cost ? `参考消费约 ¥${amapInfo.cost}` : '具体票价与预约规则请以现场或官方公告为准'),
    address: amapInfo.address,
    rating: amapInfo.rating,
    communityPraise: dossier?.communityPraise?.length
      ? dossier.communityPraise.map(s => cleanTravelProse(s) || s)
      : [spot.honestTake],
    communityWarnings: dossier?.communityWarnings?.length
      ? dossier.communityWarnings.map(s => cleanTravelProse(s) || s)
      : [spot.pitfallTip || '节假日人流偏多，建议错峰或提前查好预约与营业时间。'],
    photos,
    notes: webNotes,
    fetchedAt: new Date().toISOString(),
  };
}

const DISCOVERY_BLOCK_RE = /\n*【已选点菜清单与落脚片区】[\s\S]*?【\/已选点菜清单与落脚片区】\n*/g;

/**
 * Merge the user's locked must-visits, explicit exclusions, personal spot notes,
 * and chosen stay neighborhood cleanly into TripDraft (idempotent across repeated edits).
 */
export function applyDiscoveryToDraft(
  draft: TripDraft,
  selection: {
    mustNames: string[];
    dropNames: string[];
    stayArea?: StayAreaOption | null;
    spotNotes?: Record<string, string>;
  },
): TripDraft {
  const dropSet = new Set(selection.dropNames.map(n => n.trim()).filter(Boolean));
  const existingMust = draft.mustVisit
    .split(/[、,，;；\n]+/)
    .map(s => s.trim())
    .filter(s => s && !dropSet.has(s));
  const mergedMust = Array.from(new Set([...existingMust, ...selection.mustNames.map(s => s.trim()).filter(Boolean)]));

  const lines: string[] = ['【已选点菜清单与落脚片区】'];
  if (mergedMust.length) {
    lines.push(`必去锁死：${mergedMust.join('、')}`);
  }
  if (selection.dropNames.length) {
    lines.push(`坚决避开（禁止安排进任何一天）：${selection.dropNames.join('、')}`);
  }
  if (selection.stayArea) {
    lines.push(`选定落脚住宿片区：${selection.stayArea.name}（${selection.stayArea.vibe}；优先围绕该片区搜索携程酒店与编排每日起终点）`);
  }
  const noteEntries = Object.entries(selection.spotNotes || {})
    .map(([name, note]) => [name.trim(), note.trim()] as const)
    .filter(([name, note]) => name && note && !dropSet.has(name));
  if (noteEntries.length) {
    lines.push(`用户补充偏好：${noteEntries.map(([name, note]) => `${name}（${note}）`).join('；')}`);
  }
  lines.push('【/已选点菜清单与落脚片区】');

  const strippedNotes = draft.notes.replace(DISCOVERY_BLOCK_RE, '\n').trim();
  const block = lines.length > 2 ? lines.join('\n') : '';
  const nextNotes = [strippedNotes, block].filter(Boolean).join('\n\n').slice(0, 3000);

  return {
    ...draft,
    mustVisit: mergedMust.join('、').slice(0, 1000),
    notes: nextNotes,
  };
}
