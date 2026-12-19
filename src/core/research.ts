import {communityAffinity} from './trip-research';
import { transportPage } from './fare-research';
import { z } from 'zod';
import { request } from '../platform/bridge';
import type { Progress, ResearchEvent, Settings, Source } from './types';
import { parseJson, safeUrl } from './validation';
import { BudgetController, budgetCategories } from './budget';
import { expenseLineSchema, expenseTotal, hotelQuerySchema, hotelPageContextSchema } from './types';
import { isCtripUrl, ctripHotelSessionUrl, ctripPropertyId } from './hotels';
import { guideLinks, observedImages } from './media';
import { observedPlaces } from './route-map';
import { ApiSession } from './api-session';
import { evidencePassages } from './evidence-context';
import { factValidity, sourceTopic } from './evidence-freshness';
import { serializedToolResult, toolFailure } from './tool-result';
import { interruptedTool, type ToolExecution } from './tool-execution';
import { hotelResearchCoverage } from './hotel-research';
import { hotelSelectionMatches, observedStayDates } from './travel-party';

export type HotelRecallContext = {
  city?: string;
  checkIn?: string;
  checkOut?: string;
  adults?: number;
  rooms?: number;
  preferredArea?: string;
  mustVisit?: string;
  nightlyBudget?: number;
  community?: import('./types').TripDraft['travelResearch'];
  hotelPreference?: string;
};

/** Extract a plausible per-night reference price from search snippets or excerpts. */
export function extractSnippetNightlyPrice(text: string): number | null {
  const cleaned = text.replace(/\s+/g, ' ');
  const patterns = [
    /(?:起价|均价|参考价|房价|每晚|最低|约)\s*[¥￥]?\s*(\d{2,4})\s*(?:元|起|\/晚)?/,
    /[¥￥]\s*(\d{2,4})\s*(?:起|\/晚|每晚)/,
    /RMB\s*(\d{2,4})/i,
    /(\d{2,4})\s*元\s*(?:起|\/晚|每晚)/,
  ];
  for (const re of patterns) {
    const m = re.exec(cleaned);
    if (!m) continue;
    const val = Number(m[1]);
    if (Number.isFinite(val) && val >= 50 && val <= 6000) return val;
  }
  return null;
}

function recallTokens(text?: string, city?: string): string[] {
  if (!text) return [];
  const stripped = city ? text.replace(new RegExp(city.replace(/市$/, ''), 'g'), '') : text;
  return [...new Set(
    stripped
      .split(/[—\-–/、，,；;\s·|及与或周边一带附近片区区（）()【】]+/)
      .map(part => part.trim())
      .filter(part => part.length >= 2 && !/^(酒店|住宿|古城|市区|中心|地铁|附近|一带|周边|核心|老城|城区)$/.test(part)),
  )];
}

/**
 * Stage-1 smart recall ranking: score discovered Ctrip leads locally by preferred stay area,
 * distance penalty (avoiding airport/station mismatches), reference price fit, and rating
 * BEFORE spending scarce Ctrip WebView reads.
 */
export function rankDiscoveredHotels(sources: Source[], ctx?: HotelRecallContext): Source[] {
  const byProperty = new Map<string, Source>();
  for (const source of sources) {
    const id = ctripPropertyId(source.url);
    if (!id) continue;
    if (!byProperty.has(id)) byProperty.set(id, source);
  }
  const unique = [...byProperty.values()];
  if (!ctx) return unique;

  const areaTokens = recallTokens(ctx.preferredArea, ctx.city);
  const anchorTokens = recallTokens(ctx.mustVisit, ctx.city);
  const wantsTransitHub = /机场|动车站|高铁站|火车站|航站楼/.test(`${ctx.preferredArea || ''} ${ctx.mustVisit || ''}`);
  const wantsBnb = /民宿|客栈|青旅|民居|院落/.test(ctx.hotelPreference || '');
  const wantsHotel = /舒适|商务|高端|星级|品牌|豪华|度假|^酒店/.test(ctx.hotelPreference || '');
  const budget = ctx.nightlyBudget && ctx.nightlyBudget > 0 ? ctx.nightlyBudget : undefined;

  const score = (source: Source): number => {
    const title = source.title || '';
    const text = `${title} ${source.excerpt || ''}`;
    let pts = communityAffinity(ctx.community||[],title.split(/[-_|｜（(]/)[0]);

    // 1. Area & landmark affinity
    if (areaTokens.some(t => text.includes(t))) pts += 55;
    if (anchorTokens.some(t => text.includes(t))) pts += 20;

    // 2. Penalize airport / railway station hotels unless explicitly requested
    if (!wantsTransitHub && /机场|航站楼|动车站|高铁站|火车站|汽车站|客运站|高速服务区/.test(title)) {
      pts -= 48;
    }

    // 3. Reference price fit against nightly budget
    const refPrice = extractSnippetNightlyPrice(text);
    if (refPrice != null && budget) {
      const ratio = refPrice / budget;
      if (ratio >= 0.45 && ratio <= 1.2) pts += 24;
      else if (ratio >= 0.3 && ratio <= 1.45) pts += 10;
      else if (ratio > 1.55) pts -= 25;
      else if (ratio < 0.25 && wantsHotel) pts -= 12;
    }

    // 4. Rating bonus
    const ratingMatch = /(?:超棒|很好|棒|评分)?\s*([345]\.\d)\s*(?:\/\s*5|分|\s+(?:大床|双床|含早|免费|条))/.exec(text);
    if (ratingMatch) {
      const rating = Number(ratingMatch[1]);
      if (Number.isFinite(rating)) pts += Math.round((rating - 4.0) * 15);
    }

    // Use mentions only to prioritize investigation. A snippet cannot verify room quality.
    if (/安静|隔音好/.test(ctx.hotelPreference || '') && !/不需要安静|不在意隔音/.test(ctx.hotelPreference || '')) {
      if (/不隔音|隔音差|吵闹|噪音大|不安静/.test(text)) pts -= 10;
      else if (/安静|隔音好|闹中取静/.test(text)) pts += 8;
    }
    if (/电梯/.test(ctx.hotelPreference || '') && /有电梯|配备电梯/.test(text) && !/没有电梯/.test(text)) pts += 5;
    // 5. Style & flexibility
    if (wantsBnb && /民宿|客栈|院|居|舍/.test(title)) pts += 8;
    if (wantsHotel && /酒店|宾馆|饭店|亚朵|全季|桔子|万豪|希尔顿|假日|漫心/.test(title)) pts += 8;
    if (/免费取消/.test(text)) pts += 3;
    if (/含早餐|自助早餐|双早/.test(text)) pts += 3;

    return pts;
  };

  return unique.sort((a, b) => score(b) - score(a));
}

function inferHotelQuery(rawUrl: string, ctx?: HotelRecallContext): { propertyId: string; checkIn: string; checkOut: string; adults: number; rooms: number } | undefined {
  const id = ctripPropertyId(rawUrl);
  if (!id || !ctx?.checkIn || !ctx?.checkOut) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ctx.checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(ctx.checkOut) || ctx.checkOut <= ctx.checkIn) {
    return undefined;
  }
  const adults = Math.max(1, Math.min(20, Math.round(ctx.adults ?? 2)));
  const rooms = Math.max(1, Math.min(10, Math.round(ctx.rooms ?? 1)));
  return { propertyId: id, checkIn: ctx.checkIn, checkOut: ctx.checkOut, adults, rooms };
}

const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const string = (description: string) => ({ type: 'string', description });
const tool = (name: string, description: string, parameters: unknown) => ({ type: 'function', function: { name, description, parameters } });
type Topic = 'hotel' | 'ticket' | 'transport' | 'general';
export const recoverableResearchTools = ['web_search', 'open_page', 'find_in_page', 'find_places', 'find_nearby', 'get_weather', 'get_route'];

export class ResearchSession {
  sources: Source[] = [];
  events: ResearchEvent[] = [];
  knownUrls = new Set<string>();
  warnings: string[] = [];
  topics = new Map<string, Topic>();
  count = 0;
  tools: unknown[];
  private attempts = new Map<string, number>();
  checkpoint?: () => Promise<void>;
  completedCalls: Record<string, unknown> = {};
  hotelRecallContext?: HotelRecallContext;

  constructor(private settings: Settings, private signal: AbortSignal, private progress: (value: Progress) => void, private budget?: BudgetController, private session?: ApiSession) {
    this.tools = settings.searchEnabled ? [
      tool('web_search', '搜索公开网页。结果仅为线索，必须继续 open_page 阅读正文，不能把搜索摘要当成已核实的报价或预约规则。', object({ query: string('具体的搜索关键词，最多128字'), topic: { type: 'string', enum: ['hotel', 'ticket', 'transport', 'general'] } }, ['query'])),
      tool('open_page', '使用本机真实浏览器打开网页，读取渲染后的正文和可继续访问的链接。可访问搜索结果、官网、酒店房型和门票预订详情页。遇到登录或验证会返回限制。', object({ url: string('完整 HTTP/HTTPS 网页地址') })),
      tool('find_in_page', '在已读取的网页正文中查找票价、预约、退改、房型等关键词及其上下文，不重新请求网络。', object({ sourceId: string('来源ID，例如S2'), text: string('查找关键词') })),
    ] : [];
    if (settings.hasAmapKey) this.tools.push(
      tool('find_places', '查找地点、坐标和行政编码', object({ keywords: string('地点关键词'), city: string('城市') })),
      tool('find_nearby', '以已查询到的高德地点为中心查找一公里内的餐饮或服务设施，返回实际商户与坐标。不能从地图结果推断营业或报价。', object({ placeId: string('find_places实际返回的地点ID'), keywords: string('餐饮、游客服务、停车场等关键词') })),
      tool('get_route', '查询两坐标之间的驾车路线，结果不代表公共交通耗时', object({ origin: string('起点经度,纬度'), destination: string('终点经度,纬度') })),
    );
    if (budget) this.tools.push(
      tool('budget_status', '查询预算账本、各分类额度和已选费用。先看额度，再决定查询价格范围与候选。', object({})),
      tool('evaluate_budget', '在选定候选前核对费用。items逐项给出单价和全程数量，程序计算分类总额（含所有人/间/晚），替换该分类原金额。估算也要标明并用明细表达。超额度要换候选或先调配。commit=true记录预算内的暂选费用。', object({ category: { type: 'string', enum: budgetCategories }, items: { type: 'array', minItems: 1, maxItems: 30, items: object({ label: string('具体项目；若未核实写明估算'), unitPrice: { type: 'number', minimum: 0 }, quantity: { type: 'number', exclusiveMinimum: 0 } }) }, label: string('费用构成、数量和选择理由'), commit: { type: 'boolean' } })),
      tool('reallocate_budget', '根据真实交通、必去项目和酒店候选重新分配额度。需同时减少其他分类，所有分类合计不得超过扣除机动费用后的可用总额，且不侵占已确认费用。', object({ targets: object(Object.fromEntries(budgetCategories.map(category => [category, { type: 'number', minimum: 0 }])), []), reason: string('说明成本依据与改变的体验取舍') })),
    );
  }

  private query(operation: Parameters<typeof request>[0], payload: unknown, fresh = false, tool?: ToolExecution) {
    if (this.session) return this.session.request(operation, payload, this.signal, { stage: 'research', fresh, tool });
    if (tool?.recovery) throw interruptedTool();
    return request(operation, payload, this.signal);
  }

  private addSource(input: Omit<Source, 'id' | 'queriedAt'>, topic: Topic = 'general', queriedAt = new Date().toISOString()) {
    const url = safeUrl(input.url);
    if (!url) return undefined;
    this.knownUrls.add(url);
    // Discovered links can acquire their first body; an already read body is an
    // immutable observation. A later read gets a new citation, even at the same URL.
    let source = this.sources.find(item => item.url === url && (input.state === 'discovered' || item.state !== 'read'));
    if (!source) {
      if (this.sources.length >= 200) return undefined;
      let sequence = this.sources.length + 1;
      while (this.sources.some(item => item.id === `S${sequence}`)) sequence++;
      source = { ...input, url, id: `S${sequence}`, queriedAt };
      this.sources.push(source);
    } else if (input.state === 'read' || input.state === 'blocked') Object.assign(source, input, { url, queriedAt });
    if (topic !== 'general') this.topics.set(source.id, topic);
    this.progress({ text: '资料已更新', phase: 'research', sources: [...this.sources] });
    return source;
  }

  private rememberTool(tool: ToolExecution | undefined, value: unknown) {
    if (!tool || serializedToolResult(value).length > 64_000) return;
    const keys = Object.keys(this.completedCalls).filter(key => key.startsWith('tool:'));
    if (keys.length >= 120) delete this.completedCalls[keys[0]];
    this.completedCalls[`tool:${tool.id}`] = value;
  }

  async execute(name: string, args: Record<string, unknown>, initiatedBy: 'agent' | 'system' = 'agent', tool?: ToolExecution): Promise<unknown> {
    this.signal.throwIfAborted();
    if (tool?.recovery) {
      if (!recoverableResearchTools.includes(name)) throw interruptedTool();
      const original = this.completedCalls[`tool:${tool.id}`];
      if (original !== undefined) return original;
    }
    if (name === 'open_page' && typeof args.url === 'string') args = { ...args, url: ctripHotelSessionUrl(args.url) || args.url };
    const cacheKey = ['web_search', 'open_page'].includes(name) ? `${name}:${JSON.stringify(args, (_, value) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)}` : '';
    const cached = cacheKey && this.completedCalls[cacheKey];
    const cachedSourceIds = (cached as { sourceId?: string; results?: { sourceId: string }[] } | null)?.sourceId ? [(cached as { sourceId: string }).sourceId] : (cached as { results?: { sourceId: string }[] } | null)?.results?.map(item => item.sourceId) || [];
    if (!tool?.recovery && !args.fresh && cached && (name === 'web_search' || cachedSourceIds.length > 0 && cachedSourceIds.every(id => this.sources.some(source => source.id === id && factValidity(source, 'price').fresh)))) {
      if (tool) { this.rememberTool(tool, cached); await this.checkpoint?.(); }
      return cached;
    }
    // External allowances belong to ApiSession. Local fact/budget tools do not
    // consume a second, hidden provider quota; the harness bounds tool rounds.
    this.count++;
    const titles: Record<string, string> = { web_search: '搜索网页', open_page: '打开并阅读网页', find_in_page: '查找页面内容', find_places: '查找地图地点', find_nearby: '查找附近服务设施', get_weather: '查询天气', get_route: '核对驾车路线', budget_status: '查看预算分配', evaluate_budget: '选择前核对费用', reallocate_budget: '调配预算额度' };
    const event: ResearchEvent = { id: crypto.randomUUID(), tool: name, title: titles[name] || name,
      detail: String(args.query || args.url || args.text || args.keywords || args.city || args.label || args.reason || ''), status: 'running', startedAt: new Date().toISOString(), initiatedBy,
      ...(name === 'open_page' && typeof args.url === 'string' ? { url: args.url } : {}) };
    this.events.push(event);
    this.progress({ text: event.title, detail: event.detail, event: { ...event }, phase: 'research' });
    try {
      const queryKey = name === 'web_search' ? `search:${String(args.topic || 'general')}:${String(args.query).normalize('NFKC').toLowerCase().replace(/site:\S+|[\s，,。.!！?？]+/g, '')}` : '';
      if (!tool?.recovery && queryKey) {
        if ((this.attempts.get(queryKey) || 0) >= 2) throw new Error('同一查询已尝试两次，请改查具体产品或其他来源。');
        this.attempts.set(queryKey, (this.attempts.get(queryKey) || 0) + 1);
      }
      const result = await this.perform(name, args, tool);
      if (cacheKey && !(result as { blocked?: boolean; failed?: boolean }).blocked && !(result as { failed?: boolean }).failed) this.completedCalls[cacheKey] = result;
      this.signal.throwIfAborted();
      this.rememberTool(tool, result);
      event.status = (result as { blocked?: boolean; failed?: boolean; error?: unknown }).blocked || (result as { failed?: boolean }).failed || (result as { error?: unknown }).error ? 'error' : 'success';
      event.result = this.resultSummary(name, result);
      event.finishedAt = new Date().toISOString();
      this.progress({ text: event.title, detail: event.result, event: { ...event }, phase: 'research', ...(this.budget ? { budget: structuredClone(this.budget.strategy) } : {}) });
      await this.checkpoint?.();
      return result;
    } catch (error) {
      this.signal.throwIfAborted();
      const message = error instanceof Error ? error.message : '查询失败';
      event.status = 'error'; event.result = message; event.finishedAt = new Date().toISOString();
      this.warnings.push(`${event.title}：${message}`);
      this.progress({ text: event.title, detail: message, event: { ...event }, phase: 'research' });
      await this.checkpoint?.();
      return { ...toolFailure(error, name), note: '请尝试其他官网或详情页。不得编造读取成功、具体报价、规则或库存。已有成果将保留。' };
    }
  }

  private resultSummary(name: string, result: unknown) {
    const data = result as Record<string, unknown>;
    if (name === 'web_search') return `${String(data.provider || '网页搜索')} · 找到 ${Array.isArray(data.results) ? data.results.length : 0} 条线索${data.notice ? ` · ${data.notice}` : ''}`;
    if (name === 'open_page') return data.blocked ? `页面访问受限：${String(data.notice || '需要登录、验证或页面没有有效正文')}` : `${String(data.title)} · 已读取 ${String(data.characters)} 字 · ${String(data.engine)}${data.notice ? ` · ${data.notice}` : ''}`;
    if (name === 'find_in_page') return `找到 ${Array.isArray(data.matches) ? data.matches.length : 0} 处相关内容`;
    if (name === 'budget_status') return '已列出总额、机动费用、各分类上限与已选费用';
    if (name === 'evaluate_budget' || name === 'reallocate_budget') return `${data.accepted ? '通过' : '需要调整'} · ${String(data.reason)}`;
    return '已取得查询结果';
  }

  private async perform(name: string, args: Record<string, unknown>, tool?: ToolExecution): Promise<unknown> {
    if (this.budget && name === 'budget_status') return structuredClone(this.budget.strategy);
    if (this.budget && name === 'evaluate_budget') {
      const value = z.object({ category: z.enum(budgetCategories), items: z.array(expenseLineSchema).min(1).max(30), label: z.string().min(1).max(1000), commit: z.boolean().default(false) }).parse(args);
      return { ...this.budget.evaluate(value.category, expenseTotal(value.items), value.label, value.commit), computedItems: value.items, computedTotal: expenseTotal(value.items) };
    }
    if (this.budget && name === 'reallocate_budget') {
      const value = z.object({ targets: z.record(z.enum(budgetCategories), z.number().finite().nonnegative()), reason: z.string().min(1).max(1000) }).parse(args);
      return this.budget.reallocate(value.targets, value.reason);
    }
    if (name === 'web_search' && (this.settings.searchEnabled || tool?.recovery)) {
      const inputQuery = z.string().trim().min(1).max(128).parse(args.query);
      let topic = z.enum(['hotel', 'ticket', 'transport', 'general']).catch('general').parse(args.topic) as Topic;
      if (topic === 'general' && /酒店|宾馆|房型|房价|hotel|booking\.com|agoda/i.test(inputQuery)) topic = 'hotel';
      const query = topic === 'hotel' ? `site:ctrip.com ${inputQuery.replace(/site:\S+/g, '').replace(/Booking(?:\.com)?|Agoda|Trip\.com/gi, '携程')}`.slice(0, 128) : inputQuery;
      const payload = { query, count: 6, need_content: topic !== 'hotel' };
      const result = z.object({ provider: z.string().optional(), notice: z.string().optional(), results: z.array(z.object({ title: z.string(), url: z.string(), summary: z.string().nullish(), snippet: z.string().nullish(), content: z.string().nullish() })) }).parse(await this.query('search', payload, false, tool));
      const queriedAt = this.session?.observationTime('search', payload);
      return { provider: result.provider, notice: result.notice, results: result.results.flatMap(item => {
        if (topic === 'hotel' && !isCtripUrl(item.url)) return [];
        const body = typeof item.content === 'string' && item.content.trim().length >= 180 ? item.content.trim().slice(0, 30000) : undefined;
        const source = this.addSource({ title: item.title, url: item.url, excerpt: (item.summary || item.snippet || body || '').slice(0, 700), ...(body ? { content: body, engine: `${result.provider || '网页搜索'} 正文` } : {}), kind: 'web', state: body ? 'read' : 'discovered' }, topic, queriedAt);
        return source ? [{ sourceId: source.id, title: source.title, url: source.url, snippet: source.excerpt, state: body ? '已读正文' : '未读取正文' }] : [];
      }) };
    }
    if (name === 'open_page' && (this.settings.searchEnabled || tool?.recovery)) {
      const url = safeUrl(z.string().max(8192).parse(args.url));
      if (!url) throw new Error('网页地址无效');
      const inferredQuery = !args.hotelQuery && !tool?.recovery ? inferHotelQuery(url, this.hotelRecallContext) : undefined;
      const effectiveHotelQuery = args.hotelQuery || inferredQuery;
      const known = this.sources.find(source => source.url === url || ctripHotelSessionUrl(source.url) === url || (ctripPropertyId(url) && ctripPropertyId(source.url) === ctripPropertyId(url)));
      if (!isCtripUrl(url) && (known && this.topics.get(known.id) === 'hotel' || /(^|\.)(booking\.com|agoda\.com|trip\.com|elong\.com)$/.test(new URL(url).hostname))) throw new Error('住宿已统一使用携程，请搜索并打开 ctrip.com 下的酒店详情页；不要使用其他平台的房价或订购入口。');
      const cached = !tool?.recovery && !args.fresh && !args.hotelQuery && this.sources.find(source => source.url === url && source.state === 'read' && factValidity(source, 'price').fresh);
      if (cached) return { sourceId: cached.id, title: cached.title, url: cached.url, passages: evidencePassages(cached.content || '', this.session?.limits.pageChars || 5000), images: cached.images?.slice(0, 8).map(image => ({ id: image.id, reference: `${cached.id}:${image.id}`, caption: image.caption, kind: image.kind })), characters: cached.content?.length, queriedAt: cached.queriedAt, engine: cached.engine, cached: true, note: '原文保存在本机，可用find_in_page查询具体价格、日期、房型或退改段落；缓存资料不代表重新核价。' };
      const readPayload = effectiveHotelQuery ? { url, hotelQuery: effectiveHotelQuery } : { url };
      const page = z.object({ title: z.string().default(''), url: z.string().optional(), content: z.string(), engine: z.string().default('网页正文读取'), blocked: z.boolean().default(false), notice: z.string().optional(), links: z.array(z.object({ text: z.string(), url: z.string() })).default([]), images: z.unknown().optional(), hotelSelection: hotelPageContextSchema.shape.observed.optional() }).parse(await this.query('read_page', readPayload, !!args.fresh || !!args.hotelQuery, tool));
      const query = effectiveHotelQuery ? hotelQuerySchema.parse(effectiveHotelQuery) : undefined;
      const observed = observedStayDates(page.hotelSelection || {});
      const hotelContext = query ? { requested: query, observed, matched: hotelSelectionMatches(query, observed) } : undefined;
      const finalUrl = safeUrl(page.url || url) || url;
      page.blocked ||= page.content.length < 2200 && /登录|登入|login|sign in/i.test(page.title);
      if (!page.blocked) page.content = transportPage(finalUrl, page.content);
      const original = known;
      const topic = original ? this.topics.get(original.id) || sourceTopic(original) : sourceTopic({title:page.title,url:finalUrl} as Source);
      const relevant = page.content.split(/\n+/).map(line => line.trim()).filter(line => line.length > 12 && /预约|门票|票价|退票|退房|取消|房型|酒店|入住|[¥￥]|booking|cancel|room|price/i.test(line));
      const images = page.blocked ? [] : observedImages(page.images);
      const sourceUrl = page.blocked && ctripPropertyId(url) ? url : finalUrl;
      const source = this.addSource({ title: page.title || sourceUrl, url: sourceUrl, excerpt: (relevant.slice(0, 5).join('\n') || page.content).slice(0, 700), content: page.content.slice(0, 30000), kind: 'web', state: page.blocked ? 'blocked' : 'read', engine: page.engine, hotelContext, images, guideLinks: guideLinks(page.links) }, topic, this.session?.observationTime('read_page', { url }));
      const links = page.links.flatMap(link => { const href = safeUrl(link.url); if (!href) return []; this.knownUrls.add(href); return [{ text: link.text, url: href }]; });
      return { sourceId: source?.id, title: page.title, url: finalUrl, passages: evidencePassages(page.content, this.session?.limits.pageChars || 5000), images: images.slice(0, 8).map(image => ({ id: image.id, caption: image.caption, kind: image.kind, reference: `${source?.id}:${image.id}` })), characters: page.content.length, links: links.slice(0, 25), blocked: page.blocked, notice: page.notice, engine: page.engine, hotelContext, queriedAt: source?.queriedAt, note: '当前返回原文片段，完整正文已保存，可用find_in_page继续查询具体价格、日期、房型和退改。片段分别引用，不拼接为一段原文。' };
    }
    if (name === 'find_in_page') {
      const { sourceId, text } = z.object({ sourceId: z.string(), text: z.string().min(1).max(100) }).parse(args);
      const source = this.sources.find(source => source.id === sourceId && source.state === 'read');
      if (!source?.content) throw new Error('请先使用 open_page 读取此网页正文');
      const content = source.content, needle = text.toLowerCase(), matches: string[] = [];
      let cursor = 0;
      while (matches.length < 5) { const position = content.toLowerCase().indexOf(needle, cursor); if (position < 0) break; matches.push(content.slice(Math.max(0, position - 180), position + needle.length + 450)); cursor = position + needle.length; }
      return { sourceId, url: source.url, matches };
    }
    if ((this.settings.hasAmapKey || tool?.recovery) && name === 'find_nearby') {
      const input = z.object({ placeId: z.string(), keywords: z.string().min(2).max(100) }).parse(args);
      const anchor = this.sources.flatMap(source => source.state === 'read' ? source.places || [] : []).find(place => place.id === input.placeId);
      if (!anchor) throw new Error('需要先查询并采用实际返回的地点ID，不能编造附近查询坐标。');
      const payload = { keywords: input.keywords, location: `${anchor.longitude},${anchor.latitude}` };
      const data = await this.query('amap_nearby', payload, false, tool);
      const source = this.addSource({ title: `${anchor.name}附近服务`, url: `https://www.amap.com/search?query=${encodeURIComponent(input.keywords)}&center=${anchor.longitude},${anchor.latitude}`, excerpt: JSON.stringify(data).slice(0, 1500), kind: 'map', state: 'read', engine: '高德 Web 服务', places: observedPlaces(data) }, 'general', this.session?.observationTime('amap_nearby', payload));
      return { sourceId: source?.id, data, note: '仅证明地图地点，具体营业、价格与适用性需继续阅读网页。' };
    }
    if ((this.settings.hasAmapKey || tool?.recovery) && ['find_places', 'get_weather', 'get_route'].includes(name)) {
      const operation = { find_places: 'amap_poi', get_weather: 'amap_weather', get_route: 'amap_route' }[name] as 'amap_poi' | 'amap_weather' | 'amap_route';
      const data = await this.query(operation, args, false, tool);
      const source = this.addSource({ title: name === 'get_weather' ? '高德近期天气' : name === 'get_route' ? '高德驾车路线' : '高德地点查询', url: `https://www.amap.com/search?query=${encodeURIComponent(JSON.stringify(args))}`, excerpt: JSON.stringify(data).slice(0, 1500), kind: name === 'get_weather' ? 'weather' : 'map', state: 'read', engine: '高德 Web 服务', ...(name === 'find_places' ? { places: observedPlaces(data) } : {}) }, 'general', this.session?.observationTime(operation, args));
      return { sourceId: source?.id, data, note: '只适用于接口列出的日期与出行方式。' };
    }
    throw new Error('该工具未启用');
  }

  async runCall(name: string, argumentsText: string) {
    try { return await this.execute(name, z.record(z.unknown()).parse(parseJson(argumentsText))); }
    catch { this.signal.throwIfAborted(); return { error: '工具参数格式不正确，请重新调用。' }; }
  }

  async ensureReadCoverage(hotelTarget = 1, recallContext?: HotelRecallContext) {
    const ctx = recallContext || this.hotelRecallContext;
    const wantsTransitHub = /机场|动车站|高铁站|火车站|航站楼/.test(`${ctx?.preferredArea || ''} ${ctx?.mustVisit || ''}`);
    for (const topic of ['ticket', 'hotel'] as const) {
      if (topic === 'hotel' && hotelTarget === 0) continue;
      const enough = () => topic === 'hotel' && hotelTarget > 1
        ? hotelResearchCoverage(
            this.sources.filter(
              source =>
                factValidity(source, 'price').fresh &&
                (wantsTransitHub || !/机场|航站楼|动车站|高铁站|火车站/.test(source.title || '')),
            ),
          ).read >= hotelTarget
        : this.sources.some(source => this.topics.get(source.id) === topic && source.state === 'read' && factValidity(source, 'price').fresh);
      if (enough()) continue;
      const discovered = this.sources.filter(source => this.topics.get(source.id) === topic && source.state === 'discovered');
      const candidates = topic === 'hotel'
        ? rankDiscoveredHotels(discovered, ctx).slice(0, hotelTarget + 1)
        : discovered.slice(0, 2);
      for (const source of candidates) {
        if (this.session && this.session.availableServices() <= 0) break;
        const hotelQuery = topic === 'hotel' ? inferHotelQuery(source.url, ctx) : undefined;
        await this.execute('open_page', hotelQuery ? { url: source.url, hotelQuery } : { url: source.url }, 'system');
        if (enough()) break;
      }
    }
  }
}
