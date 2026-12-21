import type { Plugin } from 'vite';
import { readJsonBody } from './json-body';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { readPublicPage } from './web-reader';
import { loadMapTile } from './image-loader';
import { referenceImageStore } from './reference-images';
import { webMapError } from '../src/core/map-errors';
import { apiPolicySchema, apiRunSchema, type ApiPolicy, type ApiRun } from '../src/core/api-usage';
import { CHECKPOINT_CONFLICT, planningRunSchema, type PlanningRun } from '../src/core/planning-run';
import { assertTripStorageSize, planningCheckpointBytes, planningCheckpointRequestBytes, tripBackupBytes } from '../src/core/trip-size';
import { planningRunSummary } from '../src/core/planning-run-summary';
import { TripObjectConflict, tripObjectChangeSchema } from '../src/core/trip-object-change';
import { applyScopedTripDocument, scopedTripChangeSchema } from '../src/core/scoped-trip-change';
import { savedTripSchema } from '../src/core/storage';
import { editableTripDraftSchema, projectIdSchema, projectVersionSchema } from '../src/core/trip-project';
import { advanceObjectHistory, applyTripObjectChange, legacyObjectHistory, type TripObjectHistory } from './trip-object-changes';
import { assertPlanningOrders } from './trip-planning-orders';
import type { TripCatalogEntry } from '../src/core/trip-catalog';
import { assertPreviewRunSpec, confirmPreviewProject, createPreviewProject, editPreviewProject, previewBindPlan, previewPlanningSpec, previewProjectView, projectRevision, sameRequirement, TripProjectError, type PreviewTripProject } from './trip-projects';
import { admitDispatch, assertUnusedDispatch, dispatchReceipt, DispatchConflict, DispatchCooldown, providerReply, type DispatchRecord } from './provider-dispatch';
import { maxProviderTimeMs, rateLimitReceipt, retryDelayMs } from '../src/core/provider-rate-limit';
import { canRecoverHostReceipt } from '../src/core/provider-recovery';
import { getProviderPreset, isLocalBaseUrl, normalizeBaseUrl, type LlmProviderId, type SearchProviderId } from '../src/core/providers';

function planningRunTripIds(run: PlanningRun): string[] {
  return [run.tripId, run.previous?.id, run.result?.id, run.apiRun?.tripId].filter((id): id is string => typeof id === 'string');
}

type TripCommitReceipt = { commandId: string; tripId: string; requestHash: string };
const TRIP_CONFLICT = '行程已由其他窗口修改或删除，本次旧结果未覆盖；请重新打开当前记录。';

function catalogEntry(value: Record<string, unknown> | null): TripCatalogEntry {
  const id = typeof value?.id === 'string' && value.id ? value.id : null;
  const updatedAt = typeof value?.updatedAt === 'string' ? value.updatedAt : null;
  const locator = createHash('sha256').update(JSON.stringify(value)).digest('hex');
  return id ? { locator, id, updatedAt, value } : { locator, id, updatedAt, problem: 'missing_id' };
}
const PLANNING_COMMIT_CONFLICT = '待保存方案已由其他窗口更新或移除，请重新打开后操作。';
function tripCommitFingerprint(trip: Record<string, unknown>, expected: string | null): string {
  const canonical = JSON.stringify([expected, trip], (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** Development-only bridge. Production requests are implemented by Rust. */
export function previewBridge(bridgeOptions: { directory?: string; offline?: boolean } = {}): Plugin {
  const providerKeys: Record<string, string> = {};
  let bochaKey = '', tavilyKey = '', amapKey = '', amapJsKey = '', amapJsSecurity = '';
  const directory = resolve(bridgeOptions.directory || '.local');
  const referenceImage = referenceImageStore(resolve(directory, 'reference-images'));
  const file = resolve(directory, 'preview.json');
  type StoredSettings = {
    model: string;
    provider?: LlmProviderId;
    baseUrl?: string;
    providerModels?: Record<string, string>;
    fastEnabled?: boolean;
    fastProvider?: LlmProviderId;
    fastBaseUrl?: string;
    fastModel?: string;
    searchEnabled: boolean;
    searchProvider?: SearchProviderId;
    apiPolicy?: ApiPolicy;
  };
  type Store = { settings: StoredSettings; trips: Record<string, unknown>[]; tripProjects?: PreviewTripProject[]; deletedTripIds?: string[]; apiRuns?: ApiRun[]; planningRuns?: PlanningRun[]; dispatches?: DispatchRecord[]; tripCommitReceipts?: TripCommitReceipt[]; tripObjectHistories?: { tripId: string; history: TripObjectHistory }[] };
  let mutation = Promise.resolve();
  function mutate<T>(action: () => Promise<T>) {
    const pending = mutation.then(action);
    mutation = pending.then(() => undefined, () => undefined);
    return pending;
  }
  const load = async (): Promise<Store> => {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { settings: { model: 'deepseek-flash', provider: 'deepseek', searchEnabled: true, searchProvider: 'auto' }, trips: [] }; throw error; }
  };
  const persist = async (store: Store) => {
    await mkdir(directory, { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(store), 'utf8');
    await rename(`${file}.tmp`, file);
  };
  const updateUsage = (store: Store, run: ApiRun) => {
    const old = store.apiRuns?.find(value => value.id === run.id);
    if (old && run.updatedAt < old.updatedAt) return false;
    store.apiRuns = [run, ...(store.apiRuns || []).filter(value => value.id !== run.id)];
    return true;
  };
  const fastKeyAccount = (s: StoredSettings): string => {
    const primaryProv = s.provider || 'deepseek';
    const fastProv = s.fastProvider || primaryProv;
    const primaryUrl = normalizeBaseUrl(s.baseUrl) || getProviderPreset(primaryProv).baseUrl;
    const fastUrl = normalizeBaseUrl(s.fastBaseUrl) || getProviderPreset(fastProv).baseUrl;
    return fastProv === primaryProv && fastUrl !== primaryUrl ? `fast_${fastProv}` : fastProv;
  };
  const publicSettings = (store: Store) => {
    const s = store.settings;
    const primaryProv = s.provider || 'deepseek';
    const fastAccount = fastKeyAccount(s);
    const savedProviderKeys = Object.entries(providerKeys).filter(([, v]) => Boolean(v)).map(([k]) => k);
    return {
      ...s,
      provider: primaryProv,
      searchProvider: s.searchProvider || 'auto',
      hasKey: Boolean(providerKeys[primaryProv]),
      savedProviderKeys,
      hasFastKey: Boolean(providerKeys[fastAccount] || (s.fastProvider ? providerKeys[s.fastProvider] : '')),
      hasBochaKey: Boolean(bochaKey),
      hasTavilyKey: Boolean(tavilyKey),
      hasAmapKey: Boolean(amapKey),
      hasAmapJsKey: Boolean(amapJsKey),
      hasAmapJsSecurity: Boolean(amapJsSecurity),
    };
  };
  async function upstream(operation: string, payload: unknown) {
    if (operation === 'load_image') return referenceImage(payload, false, bridgeOptions.offline);
    if (bridgeOptions.offline) throw new Error('本验收环境禁止外部请求；仅使用合成资料与本机计算。');
    if (operation === 'map_tile') { const data = z.object({ z: z.number(), x: z.number(), y: z.number() }).parse(payload); return loadMapTile(data.z, data.x, data.y); }
    if (operation === 'read_page') {
      const parsed = z.object({
        url: z.string().url(),
        hotelQuery: z.object({
          propertyId: z.string().optional(),
          checkIn: z.string().optional(),
          checkOut: z.string().optional(),
          adults: z.number().optional(),
          rooms: z.number().optional(),
        }).optional(),
      }).parse(payload);
      let targetUrl = parsed.url;
      if (parsed.hotelQuery?.checkIn && parsed.hotelQuery?.checkOut) {
        try {
          const u = new URL(targetUrl);
          if (u.hostname.endsWith('ctrip.com') && (!u.searchParams.get('checkin') || !u.searchParams.get('checkout'))) {
            if (parsed.hotelQuery.propertyId) {
              const dated = new URL(`https://hotels.ctrip.com/hotels/${parsed.hotelQuery.propertyId}.html`);
              dated.searchParams.set('checkin', parsed.hotelQuery.checkIn);
              dated.searchParams.set('checkout', parsed.hotelQuery.checkOut);
              if (parsed.hotelQuery.adults) dated.searchParams.set('adult', String(parsed.hotelQuery.adults));
              if (parsed.hotelQuery.rooms) dated.searchParams.set('crn', String(parsed.hotelQuery.rooms));
              targetUrl = dated.toString();
            }
          }
        } catch {
          // keep targetUrl
        }
      }
      return readPublicPage(targetUrl);
    }
    const store = await load();
    if (operation === 'search') {
      const data = z.object({ query: z.string().min(1).max(128), need_content: z.boolean().optional() }).parse(payload);
      const searchMode: SearchProviderId = store.settings.searchProvider || 'auto';
      const notices: string[] = [];
      // 1. Bocha (博查中文搜索)
      if ((searchMode === 'bocha' || searchMode === 'auto') && bochaKey) {
        try {
          const response = await fetch('https://api.bochaai.com/v1/web-search', {
            method: 'POST',
            headers: { Authorization: `Bearer ${bochaKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: data.query, count: 6, summary: true }),
            signal: AbortSignal.timeout(25000),
          });
          if (response.ok) {
            const json = await response.json() as { data?: { webPages?: { value?: Array<{ name?: string; url?: string; snippet?: string; summary?: string }> } } };
            const items = (json.data?.webPages?.value || [])
              .filter(item => item.url)
              .map(item => ({ title: item.name || item.url || '', url: item.url!, summary: item.summary || item.snippet || '', content: item.summary || item.snippet || '' }));
            if (items.length) return { results: items, provider: '博查搜索' };
          }
          notices.push(`博查搜索返回 HTTP ${response.status}`);
        } catch { notices.push('博查搜索暂不可用'); }
      }
      // 2. Tavily Search
      if ((searchMode === 'tavily' || searchMode === 'auto') && tavilyKey) {
        try {
          const response = await fetch('https://api.tavily.com/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ api_key: tavilyKey, query: data.query, max_results: 6, include_raw_content: !!data.need_content }),
            signal: AbortSignal.timeout(25000),
          });
          if (response.ok) {
            const json = await response.json() as { results?: Array<{ title?: string; url?: string; content?: string; raw_content?: string }> };
            const items = (json.results || [])
              .filter(item => item.url)
              .map(item => ({ title: item.title || item.url || '', url: item.url!, summary: item.content || '', content: item.raw_content || item.content || '' }));
            if (items.length) return { results: items, provider: 'Tavily 搜索' };
          }
          notices.push(`Tavily 返回 HTTP ${response.status}`);
        } catch { notices.push('Tavily 搜索暂不可用'); }
      }
      // 3. DeepSeek Search (only when primary provider is DeepSeek and key exists)
      const primaryProv = store.settings.provider || 'deepseek';
      if (primaryProv === 'deepseek' && providerKeys.deepseek) {
        try {
          const response = await fetch('https://api.deepseek.com/v1/tools/search', { method: 'POST', headers: { Authorization: `Bearer ${providerKeys.deepseek}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: data.query, count: 6, need_content: !!data.need_content }), signal: AbortSignal.timeout(25000) });
          if (response.ok) { const result = await response.json() as { results?: unknown[] }; if (result.results?.length) return { ...result, provider: 'DeepSeek Search' }; }
          notices.push(`DeepSeek Search 返回 HTTP ${response.status}`);
        } catch { notices.push('DeepSeek Search 暂不可用'); }
      }
      // 4. Free public fallback (Bing + DuckDuckGo)
      for (const base of ['https://www.bing.com/search', 'https://html.duckduckgo.com/html/']) {
        try { const page = await readPublicPage(`${base}?q=${encodeURIComponent(data.query)}`); if (page.results.length) return { results: page.results, provider: '公开网页搜索', notice: notices.join('；') }; } catch { /* Try the next public search engine. */ }
      }
      throw new Error(`网页搜索未能取得结果。${notices.join('；')}。可在需求中提供景区或酒店官网链接供直接阅读。`);
    }
    let url: string, options: RequestInit;
    if (operation === 'chat' || operation === 'models') {
      const obj = payload && typeof payload === 'object' ? { ...(payload as Record<string, unknown>) } : {};
      const useFast = obj.__slot === 'fast' && Boolean(store.settings.fastEnabled);
      delete obj.__slot;
      const overrideProvider = operation === 'models' && typeof obj.__provider === 'string' ? obj.__provider.trim() : '';
      const overrideBaseUrl = operation === 'models' && typeof obj.__baseUrl === 'string' ? obj.__baseUrl.trim() : '';
      const overrideApiKey = operation === 'models' && typeof obj.__apiKey === 'string' ? obj.__apiKey.trim() : '';
      delete obj.__provider;
      delete obj.__baseUrl;
      delete obj.__apiKey;
      const provider: LlmProviderId = (overrideProvider || (useFast ? store.settings.fastProvider : store.settings.provider) || 'deepseek') as LlmProviderId;
      const preset = getProviderPreset(provider);
      const baseUrl = normalizeBaseUrl(overrideBaseUrl || (useFast ? store.settings.fastBaseUrl : store.settings.baseUrl)) || preset.baseUrl;
      if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) throw new Error(`请先配置 ${preset.name} 的有效接口地址（Base URL）`);
      const account = useFast ? fastKeyAccount(store.settings) : provider;
      const key = overrideApiKey || providerKeys[account] || providerKeys[provider] || '';
      const publicModels = operation === 'models' && Boolean(preset.publicModelList);
      const requiresKey = publicModels ? false : (provider === 'custom' ? !isLocalBaseUrl(baseUrl) : preset.requiresKey);
      if (requiresKey && !key) throw new Error(`请先在「设置」中配置 ${preset.name} 的 API Key`);
      if (operation === 'chat' && 'thinking' in obj) {
        const thinkingObj = obj.thinking as { type?: string } | undefined;
        if (provider === 'qwen') {
          if (thinkingObj?.type === 'disabled') obj.enable_thinking = false;
          delete obj.thinking;
        } else if (!preset.supportsThinking) {
          delete obj.thinking;
        }
      }
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (key) headers.Authorization = `Bearer ${key}`;
      if (provider === 'openrouter') {
        headers['HTTP-Referer'] = 'https://shitu.local';
        headers['X-Title'] = 'Shitu Travel Assistant';
      }
      url = `${baseUrl}/${operation === 'models' ? 'models' : 'chat/completions'}`;
      options = {
        method: operation === 'models' ? 'GET' : 'POST',
        headers,
        ...(operation === 'models' ? {} : { body: JSON.stringify(obj) }),
        signal: AbortSignal.timeout(operation === 'models' ? 15000 : 180000),
      };
    } else if (operation === 'open_meteo') {
      const {latitude, longitude} = z.object({latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180)}).parse(payload);
      url = 'https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
        latitude: String(latitude), longitude: String(longitude), timezone:'Asia/Shanghai', forecast_days:'16',
        daily:'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      });
      options = { signal: AbortSignal.timeout(10000) };
    } else {
      if (!amapKey) throw new Error('请先配置高德 Web 服务 Key');
      let path: string, params: Record<string, string>;
      if (operation === 'amap_poi') {
        const data = z.object({ offset:z.number().int().min(1).max(25).optional(), types:z.string().max(60).regex(/^[0-9|]+$/).optional(), keywords: z.string().max(100), city: z.string().max(60), extensions: z.enum(['base', 'all']).optional() }).parse(payload);
        path = '/v3/place/text'; params = { keywords: data.keywords, city: data.city, citylimit: data.city === '全国' ? 'false' : 'true', offset: String(data.offset||5), ...(data.types?{types:data.types}:{}), extensions: data.extensions || 'base' };
      } else if (operation === 'amap_nearby') {
        const data = z.object({ keywords: z.string().min(2).max(100), extensions: z.enum(['base', 'all']).optional(), location: z.string().regex(/^-?\d{1,3}(\.\d+)?,\s*-?\d{1,2}(\.\d+)?$/) }).parse(payload);
        const category = ({ 餐饮: '050000', 美食: '050000', 餐厅: '050000', 吃饭: '050000', 酒店: '100000', 住宿: '100000', 停车场: '150900' } as Record<string, string>)[data.keywords];
        const dining = data.extensions === 'all';
        path = '/v3/place/around'; params = { location: data.location, ...(category ? { types: category } : { keywords: data.keywords }), radius: dining ? '1500' : '1000', sortrule: dining ? 'weight' : 'distance', offset: dining ? '25' : '5', extensions: dining ? 'all' : 'base' };
      } else if (operation === 'amap_geocode') {
        const data = z.object({ address: z.string().min(1).max(160), city: z.string().min(1).max(160) }).parse(payload);
        path = '/v3/geocode/geo'; params = data;
      } else if (operation === 'amap_route_detail') {
        const coordinate = z.string().regex(/^-?\d{1,3}(\.\d+)?,\s*-?\d{1,2}(\.\d+)?$/);
        const data = z.object({ mode: z.enum(['driving', 'walking', 'transit']), origin: coordinate, destination: coordinate, city: z.string().max(160).optional(), cityd: z.string().max(160).optional() }).parse(payload);
        path = `/v3/direction/${data.mode === 'transit' ? 'transit/integrated' : data.mode}`;
        params = { origin: data.origin, destination: data.destination, ...(data.mode === 'walking' ? {} : { extensions: 'all', strategy: '0' }), ...(data.mode === 'transit' ? { city: data.city || '', cityd: data.cityd || data.city || '' } : {}) };
        if (data.mode === 'transit' && !params.city) throw new Error('公交路线需要明确出发城市');
      } else if (operation === 'amap_weather') {
        const data = z.object({ city: z.string().regex(/^\d{6}$/) }).parse(payload);
        path = '/v3/weather/weatherInfo'; params = { ...data, extensions: 'all' };
      } else if (operation === 'amap_route') {
        const coordinate = z.string().regex(/^-?\d{1,3}(\.\d+)?,\s*-?\d{1,2}(\.\d+)?$/);
        const data = z.object({ origin: coordinate, destination: coordinate }).parse(payload);
        path = '/v3/direction/driving'; params = { ...data, extensions: 'base' };
      } else throw new Error('不支持的查询操作');
      url = `https://restapi.amap.com${path}?${new URLSearchParams({ ...params, key: amapKey, output: 'JSON' })}`;
      options = { signal: AbortSignal.timeout(30000) };
    }
    const response = await fetch(url, { ...options, redirect: 'error' });
    if (!response.ok) {
      const observedAt = Date.now(), retryAfter = retryDelayMs(response.headers.get('retry-after'), observedAt);
      const message = ({ 401: 'API 密钥无效，请检查当前服务商设置', 402: '账户余额不足或配额已用尽', 404: '接口地址或模型 ID 不存在，请核对 Base URL 与模型名称', 429: '请求过于频繁，请稍后重试' } as Record<number, string>)[response.status] || `数据服务暂不可用（${response.status}）`;
      throw Object.assign(new Error(message), { status: response.status, retryAfter, ...(response.status === 429 && { retryAtMs: Math.min(maxProviderTimeMs, observedAt + retryAfter) }) });
    }
    const data = await response.json() as Record<string, unknown>;
    if (operation.startsWith('amap_') && data.status !== '1') throw new Error(webMapError(data.infocode));
    if (operation === 'amap_route') {
      const route = data.route as { paths?: Record<string, unknown>[] };
      return { route: { paths: route?.paths?.slice(0, 2).map(path => ({ distance: path.distance, duration: path.duration, tolls: path.tolls, traffic_lights: path.traffic_lights })) } };
    }
    if (operation === 'amap_route_detail') {
      const route = data.route as Record<string, unknown> | undefined;
      if (route) for (const field of ['paths', 'transits']) if (Array.isArray(route[field])) route[field] = route[field].slice(0, 1);
    }
    return data;
  }
  return {
    name: 'local-preview-bridge',
    configureServer(server) {
      const port = server.config.server.port || 1420;
      server.middlewares.use('/__bridge/', async (req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        const reply = (status: number, data: unknown) => { res.statusCode = status; res.end(JSON.stringify(data)); };
        const host = req.headers.host || '';
        if (req.method !== 'POST' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '') || ![`127.0.0.1:${port}`, `localhost:${port}`].includes(host) || (req.headers.origin && req.headers.origin !== `http://${host}`)) { reply(403, { error: '仅允许本机应用访问' }); return; }
        try {
          const command = (req.url || '/').split('?')[0].replace(/^\//, '');
          const limit = command === 'save_planning_run' ? planningCheckpointRequestBytes : command === 'save_trip' || command === 'commit_scoped_trip_change' ? tripBackupBytes : undefined;
          const args = await readJsonBody(req, limit) as Record<string, unknown>;
          if (command === 'api_request') {
            const operation = String(args.operation);
            if (args.planningRunId === undefined && (args.permit !== undefined || args.lease !== undefined || args.dispatchOwner !== undefined)) throw new DispatchConflict('调用许可缺少对应的规划任务。', 'invalid_input');
            const admission = args.planningRunId === undefined ? undefined : await mutate(async () => {
              const id = z.string().min(1).max(100).parse(args.planningRunId);
              const store = await load();
              const records = store.dispatches?.filter(item => item.runId === id) || [];
              assertUnusedDispatch(records, args.permit);
              const run = store.planningRuns?.find(run => run.id === id && run.status === 'running');
              const tripId = run && planningRunTripIds(run)[0];
              if (!run || !tripId || store.deletedTripIds?.includes(tripId)) throw new DispatchConflict(CHECKPOINT_CONFLICT, 'interrupted');
              const project = store.tripProjects?.find(project => project.id === tripId);
              const revision = store.tripObjectHistories?.find(record => record.tripId === tripId)?.history.revision ?? null;
              try { if (!run.auxiliary) assertPreviewRunSpec(project, revision, tripId, run, true); }
              catch (error) { if (error instanceof TripProjectError) throw new DispatchConflict(error.message, error.code); throw error; }
              if (run.dispatchOwner !== args.dispatchOwner) throw new DispatchConflict('任务已由另一个执行器接续，旧请求没有放行。', 'interrupted');
              if (run.auxiliary?.kind === 'media' && operation !== 'read_page') throw new DispatchConflict('图片补查只能读取已发现的页面。', 'invalid_input');
              if (run.auxiliary?.kind === 'weather' && !['amap_geocode', 'amap_weather', 'open_meteo'].includes(operation)) throw new DispatchConflict('天气补查只允许核对城市和出行预报。', 'invalid_input');
              const admitted = admitDispatch(records, id, run.apiRun, operation, args.payload, args.permit, run.dispatchOwner);
              store.dispatches = [...store.dispatches || [], admitted];
              await persist(store);
              return admitted;
            });
            const recordReceipt = (receipt: DispatchRecord['receipt'], value?: unknown) => {
              if (!admission) return;
              const observedAt = Date.now();
              return mutate(async () => {
                const store = await load();
                const persisted = store.dispatches?.filter(item => item.runId === admission.runId) || [];
                const record = persisted.find(item => item.id === admission.id);
                if (!record || record.receipt) return;
                record.receipt = receipt;
                if (receipt === 'success') record.reply = providerReply(persisted, !!store.planningRuns?.find(run => run.id === record.runId)?.auxiliary, observedAt, value);
                const rejection = receipt === 'rejected' ? rateLimitReceipt(value, observedAt) : undefined;
                if (rejection) record.rateLimit = { observedAtMs: observedAt, rejection };
                await persist(store);
              });
            };
            let result: unknown;
            try {
              result = await upstream(operation, args.payload);
            } catch (error) {
              await recordReceipt(dispatchReceipt(error), error);
              throw error;
            }
            await recordReceipt('success', result);
            reply(200, result);
            return;
          }
          if (command === 'load_cached_reference_image') { reply(200, await referenceImage(args.payload, true)); return; }
          const action = async () => {
            const store = await load();
            const objectHistory = (id: string, existing?: Record<string, unknown>) => store.tripObjectHistories?.find(item => item.tripId === id)?.history ?? (existing && legacyObjectHistory(existing));
            const recordObjectHistory = (id: string, history: TripObjectHistory) => {
              store.tripObjectHistories = [...store.tripObjectHistories?.filter(item => item.tripId !== id) || [], { tripId: id, history }];
            };
            const tripById = (id: string) => store.trips.find(trip => trip?.id === id);
            const projectById = (id: string) => store.tripProjects?.find(project => project.id === id);
            const planRevision = (id: string) => objectHistory(id, tripById(id))?.revision ?? null;
            const projectView = (project: PreviewTripProject) => previewProjectView(project, planRevision(project.id));
            const retireTrip = (id: string) => {
              const runs = new Set(store.planningRuns?.filter(run => planningRunTripIds(run).includes(id)).map(run => run.id));
              store.deletedTripIds = [...new Set([...store.deletedTripIds || [], id])];
              store.trips = store.trips.filter(trip => trip?.id !== id);
              store.tripProjects = store.tripProjects?.filter(project => project.id !== id);
              store.tripCommitReceipts = store.tripCommitReceipts?.filter(receipt => receipt.tripId !== id);
              store.tripObjectHistories = store.tripObjectHistories?.filter(item => item.tripId !== id);
              store.planningRuns = store.planningRuns?.filter(run => !runs.has(run.id));
              store.dispatches = store.dispatches?.filter(call => !runs.has(call.runId));
            };
            if (command === 'list_trip_projects') return (store.tripProjects || []).map(projectView).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
            if (['load_trip_project', 'create_trip_project', 'save_trip_project_draft', 'confirm_trip_project', 'delete_trip_project', 'list_trip_spec_versions', 'load_trip_spec_version'].includes(command)) {
              const id = projectIdSchema.parse(args.id);
              let project = projectById(id);
              if (command === 'load_trip_project') return project ? projectView(project) : null;
              if (command === 'list_trip_spec_versions') return project?.specs.slice().reverse() ?? [];
              if (command === 'load_trip_spec_version') {
                const version = projectVersionSchema.parse(args.version);
                return project?.specs.find(value => value.version === version) ?? null;
              }
              if (command === 'create_trip_project') {
                if (store.deletedTripIds?.includes(id)) throw new TripProjectError('trip_project_deleted', '这份旅行已删除，无法恢复到原记录。');
                if (project) return projectView(project);
                project = createPreviewProject(id, editableTripDraftSchema.parse(args.draft), tripById(id), planRevision(id) ?? undefined);
                store.tripProjects = [...(store.tripProjects || []), project];
                await persist(store);
                return projectView(project);
              }
              if (!project) throw new TripProjectError('trip_project_deleted', '这份旅行已删除或不存在。');
              const expected = projectVersionSchema.parse(args.expectedRevision);
              if (command === 'delete_trip_project') {
                projectRevision(project, expected);
                if (tripById(id)) throw new TripProjectError('trip_project_conflict', '这份旅行已保存正式行程，请从行程列表删除。');
                retireTrip(id);
                await persist(store);
                return null;
              }
              const edited = command === 'confirm_trip_project' ? confirmPreviewProject(project, expected) : editPreviewProject(project, expected, editableTripDraftSchema.parse(args.draft));
              if (edited) await persist(store);
              return projectView(project);
            }
            if (command === 'get_settings') return publicSettings(store);
            if (command === 'load_api_runs') return (store.apiRuns || []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 200);
            const deletedRun = (run: PlanningRun) => planningRunTripIds(run).some(id => store.deletedTripIds?.includes(id));
            if (command === 'load_planning_run_summaries') return (store.planningRuns || []).filter(run => !deletedRun(run)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).flatMap(run => {
              const summary = run.draft && planningRunSummary(run);
              return summary ? [summary] : [];
            }).slice(0, 40);
            if (command === 'load_planning_run') {
              const id = z.string().min(1).max(100).parse(args.id);
              return store.planningRuns?.find(run => run.id === id && run.status !== 'discarded' && !deletedRun(run)) ?? null;
            }
            if (command === 'load_planning_provider_receipts') {
              const id = z.string().min(1).max(100).parse(args.id);
              const run = store.planningRuns?.find(run => run.id === id && run.status !== 'discarded' && run.status !== 'completed' && !deletedRun(run));
              if (!run?.apiRun) return [];
              if (run.dispatchOwner !== args.dispatchOwner) throw new DispatchConflict('任务已由另一个执行器接续，请重新打开。', 'interrupted');
              const tripId = planningRunTripIds(run)[0];
              if (!run.auxiliary && tripId) assertPreviewRunSpec(projectById(tripId), planRevision(tripId), tripId, run, true);
              const interrupted = run.apiRun.calls.filter(canRecoverHostReceipt);
              const ids = new Set(interrupted.map(call => call.id));
              const records = store.dispatches?.filter(item => item.runId === id) || [];
              const replies = records.filter(item => item.reply && ids.has(item.id)).map(item => ({
                id: item.id, operation: item.operation, stage: item.stage, digest: item.digest, ...item.reply,
              }));
              const rateLimits = records.filter(item => item.rateLimit && ids.has(item.id)).map(item => ({
                kind: 'rate_limited', id: item.id, operation: item.operation, stage: item.stage, digest: item.digest, ...item.rateLimit,
              }));
              const admitted = new Set(records.map(item => item.id));
              const unused = run.dispatchOwner ? interrupted.flatMap(call => !admitted.has(call.id) && call.requestDigest && call.hostAdmission?.kind === 'preview' && call.hostAdmission.token !== run.dispatchOwner
                ? [{ kind: 'not_admitted', id: call.id, operation: call.operation, stage: call.stage, digest: call.requestDigest, owner: call.hostAdmission }] : []) : [];
              return [...replies, ...rateLimits, ...unused];
            }
            if (command === 'has_planning_commit_receipt') {
              const { runId, commandId } = z.object({ runId: z.string().min(1).max(100), commandId: z.string().min(1).max(100) }).parse(args);
              const run = store.planningRuns?.find(run => run.id === runId && run.status !== 'discarded' && !deletedRun(run));
              if (!run?.result || run.submission?.commandId !== commandId || run.submission.review === 'pending') return false;
              const receipt = store.tripCommitReceipts?.find(receipt => receipt.commandId === commandId);
              return !!receipt && receipt.tripId === run.result.id && receipt.requestHash === tripCommitFingerprint(run.result, run.submission.baseUpdatedAt);
            }
            if (command === 'load_planning_runs') {
              const runs = (store.planningRuns || []).filter(run => run.status !== 'discarded' && !deletedRun(run)).sort((a,b)=>Number(a.status==='completed')-Number(b.status==='completed') || b.updatedAt.localeCompare(a.updatedAt)).slice(0, 40);
              let bytes = 2;
              const index = runs.findIndex(run => {
                bytes += Buffer.byteLength(JSON.stringify(run), 'utf8') + 1;
                return bytes > planningCheckpointRequestBytes;
              });
              return index < 0 ? runs : runs.slice(0, index);
            }
            if (command === 'save_planning_run') {
              const run = planningRunSchema.parse(args.run) as PlanningRun;
              const expected = z.number().int().safe().positive().nullable().parse(args.expectedRevision);
              if (run.revision !== (expected ?? 0) + 1) throw new Error('任务检查点必须按连续版本保存');
              if (Buffer.byteLength(JSON.stringify(run), 'utf8') > planningCheckpointBytes) throw new Error('任务检查点超过 104 MB，请精简本次调查资料后重试。');
              const old = store.planningRuns?.find(value => value.id === run.id);
              if (deletedRun(run) || old && deletedRun(old)) throw new Error(CHECKPOINT_CONFLICT);
              if (old?.revision === run.revision && isDeepStrictEqual(old, run)) return null;
              if ((old?.revision ?? null) !== expected || old?.status === 'discarded') throw new Error(CHECKPOINT_CONFLICT);
              if (run.auxiliary || old?.auxiliary) {
                const intent = (value: PlanningRun | undefined) => value?.auxiliary?.kind === 'map' ? value.auxiliary.input : value?.auxiliary?.kind === 'media' ? value.auxiliary.target : undefined;
                if (run.mode !== 'auxiliary' || !run.auxiliary || !run.previous || run.tripId !== run.previous.id || !tripById(run.tripId) || run.specVersion !== undefined || run.result || run.submission ||
                    old && (old.auxiliary?.kind !== run.auxiliary.kind || !isDeepStrictEqual(old.previous, run.previous) || !isDeepStrictEqual(intent(old), intent(run)))) throw new Error(CHECKPOINT_CONFLICT);
              }
              if (old && (old.specVersion !== run.specVersion || old.specVersion !== undefined && old.tripId !== run.tripId)) throw new Error(CHECKPOINT_CONFLICT);
              const tripId = planningRunTripIds(run)[0];
              if (tripId && !run.auxiliary) assertPreviewRunSpec(projectById(tripId), planRevision(tripId), tripId, run, run.status === 'running' && old?.status !== 'running');
              else if (run.specVersion !== undefined) throw new Error(CHECKPOINT_CONFLICT);
              store.planningRuns = [run, ...(store.planningRuns || []).filter(value => value.id !== run.id)];
              if (run.apiRun) updateUsage(store, run.apiRun);
              await persist(store);
              return null;
            }
            if (command === 'save_api_run') {
              if (updateUsage(store, apiRunSchema.parse(args.run))) await persist(store);
              return null;
            }
            if (command === 'get_map_config') return { key: amapJsKey, securityJsCode: amapJsSecurity };
            if (command === 'load_trips') return [...store.trips].filter(trip => typeof trip?.id === 'string').sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
            if (command === 'load_trip') return store.trips.find(trip => trip?.id === args.id) ?? null;
            if (command === 'load_trip_catalog') {
              const entries = store.trips.map(catalogEntry).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
              return { entries, hasUpgradeBackup: false };
            }
            if (command === 'load_raw_trip_record') {
              const locator = z.string().regex(/^[a-f0-9]{64}$/).parse(args.locator);
              const record = store.trips.find(trip => catalogEntry(trip).locator === locator);
              if (record === undefined) throw new Error('原始记录已变更或已移除，请刷新旅行目录后重试。');
              return { format: 'shitu-trip-recovery', version: 1, origin: 'local-preview',
                record: { storage: 'json-value', base64: Buffer.from(JSON.stringify(record), 'utf8').toString('base64') } };
            }
            if (command === 'save_settings') {
              const providerEnum = z.enum(['deepseek', 'openai', 'openrouter', 'gemini', 'qwen', 'zhipu', 'kimi', 'siliconflow', 'ollama', 'custom']);
              const parsedSettings = z.object({
                model: z.string().trim().min(1).max(160),
                provider: providerEnum.default('deepseek'),
                baseUrl: z.string().trim().max(300).optional(),
                providerModels: z.record(z.string().max(160)).optional(),
                fastEnabled: z.boolean().optional(),
                fastProvider: providerEnum.optional(),
                fastBaseUrl: z.string().trim().max(300).optional(),
                fastModel: z.string().trim().max(160).optional(),
                searchEnabled: z.boolean(),
                searchProvider: z.enum(['auto', 'bocha', 'tavily']).optional(),
                apiPolicy: apiPolicySchema.default('balanced'),
              }).parse(args.settings);
              store.settings = {
                ...parsedSettings,
                baseUrl: normalizeBaseUrl(parsedSettings.baseUrl) || undefined,
                fastBaseUrl: normalizeBaseUrl(parsedSettings.fastBaseUrl) || undefined,
              };
              const primaryProv = store.settings.provider || 'deepseek';
              if (args.clearKey) delete providerKeys[primaryProv];
              else if (typeof args.apiKey === 'string' && args.apiKey.trim()) providerKeys[primaryProv] = args.apiKey.trim();
              const fastAcc = fastKeyAccount(store.settings);
              if (args.clearFastKey) delete providerKeys[fastAcc];
              else if (typeof args.fastApiKey === 'string' && args.fastApiKey.trim()) providerKeys[fastAcc] = args.fastApiKey.trim();
              if (args.clearBochaKey) bochaKey = '';
              else if (typeof args.bochaKey === 'string' && args.bochaKey.trim()) bochaKey = args.bochaKey.trim();
              if (args.clearTavilyKey) tavilyKey = '';
              else if (typeof args.tavilyKey === 'string' && args.tavilyKey.trim()) tavilyKey = args.tavilyKey.trim();
              if (args.clearAmapKey) amapKey = ''; else if (typeof args.amapKey === 'string' && args.amapKey.trim()) amapKey = args.amapKey.trim();
              if (args.clearAmapJs) { amapJsKey = ''; amapJsSecurity = ''; }
              else {
                if (typeof args.amapJsKey === 'string' && args.amapJsKey.trim()) amapJsKey = args.amapJsKey.trim();
                if (typeof args.amapJsSecurity === 'string' && args.amapJsSecurity.trim()) amapJsSecurity = args.amapJsSecurity.trim();
              }
              await persist(store); return publicSettings(store);
            }
            if (command === 'apply_trip_object_change') {
              const change = tripObjectChangeSchema.parse(args.change);
              const requestHash = tripCommitFingerprint({ tripObjectChange: change }, null);
              const existing = tripById(change.tripId);
              if (!existing || store.deletedTripIds?.includes(change.tripId)) throw new Error('这份行程已删除或不存在，当前变更未保存。');
              const history = objectHistory(change.tripId, existing)!;
              const receipt = store.tripCommitReceipts?.find(item => item.commandId === change.commandId);
              if (receipt) {
                if (receipt.tripId !== change.tripId || receipt.requestHash !== requestHash) throw new Error('这次保存指令已用于不同内容，请从当前行程重新发起。');
                return { trip: existing, revision: history.revision };
              }
              const result = applyTripObjectChange(existing, history, change);
              assertTripStorageSize(result.trip);
              recordObjectHistory(change.tripId, result.history);
              if (result.history.revision !== history.revision) previewBindPlan(projectById(change.tripId), result.history.revision);
              store.trips = [result.trip, ...store.trips.filter(item => item?.id !== change.tripId)];
              store.tripCommitReceipts = [...store.tripCommitReceipts || [], { commandId: change.commandId, tripId: change.tripId, requestHash }];
              await persist(store);
              return { trip: result.trip, revision: result.history.revision };
            }
            if (command === 'commit_scoped_trip_change') {
              const change = scopedTripChangeSchema.parse(args.change);
              if (change.scope.kind === 'weather' && !(store.planningRuns || []).some(run => run.mode === 'auxiliary' && run.auxiliary?.kind === 'weather' && run.tripId === change.tripId && isDeepStrictEqual(run.scopedSubmission, change))) {
                throw new Error('天气资料缺少已登记的补查结果，当前行程已保留。');
              }
              const requestHash = tripCommitFingerprint({ scopedTripChange: change }, null);
              const existing = tripById(change.tripId);
              if (!existing || store.deletedTripIds?.includes(change.tripId)) throw new Error('这份行程已删除或不存在，当前修改未保存。');
              const history = objectHistory(change.tripId, existing)!;
              const receipt = store.tripCommitReceipts?.find(item => item.commandId === change.commandId);
              if (receipt) {
                if (receipt.tripId !== change.tripId || receipt.requestHash !== requestHash) throw new Error('这次保存指令已用于不同内容，请从当前行程重新发起。');
                return { trip: existing, revision: history.revision };
              }
              if (existing.updatedAt !== change.baseUpdatedAt) throw Object.assign(new Error('行程已有新版本，正在核对局部修改是否仍然适用。'), { code: 'trip_scope_stale' });
              const trip = applyScopedTripDocument(existing, change);
              const edited = !isDeepStrictEqual(trip, existing);
              if (edited) {
                trip.updatedAt = new Date(Math.max(Date.now(), Date.parse(change.baseUpdatedAt) + 1)).toISOString();
                savedTripSchema.parse(trip);
                assertTripStorageSize(trip);
                const nextHistory = advanceObjectHistory(history, trip);
                recordObjectHistory(change.tripId, nextHistory);
                previewBindPlan(projectById(change.tripId), nextHistory.revision);
                store.trips = [trip, ...store.trips.filter(item => item?.id !== change.tripId)];
              }
              store.tripCommitReceipts = [...store.tripCommitReceipts || [], { commandId: change.commandId, tripId: change.tripId, requestHash }];
              await persist(store);
              return { trip, revision: history.revision + Number(edited) };
            }
            if (command === 'save_trip') {
              const trip = z.object({ id: z.string().min(1), updatedAt: z.string() }).passthrough().parse(args.trip);
              assertTripStorageSize(trip);
              const expected = z.string().nullish().parse(args.expectedUpdatedAt) ?? null;
              const commandId = z.string().refine(id => Boolean(id.trim()) && Buffer.byteLength(id) <= 100, '保存指令ID无效').nullish().parse(args.commandId);
              const existing = tripById(trip.id);
              if (store.deletedTripIds?.includes(trip.id)) throw new Error(TRIP_CONFLICT);
              const requestHash = commandId ? tripCommitFingerprint(trip, expected) : undefined;
              const receipt = commandId ? store.tripCommitReceipts?.find(item => item.commandId === commandId) : undefined;
              if (receipt) {
                if (receipt.tripId !== trip.id || receipt.requestHash !== requestHash) throw new Error('这次保存指令已用于不同内容，请从当前行程重新发起。');
                if (!existing) throw new Error(TRIP_CONFLICT);
                return existing;
              }
              if (existing && Number(existing.schemaVersion || 1) > Number(trip.schemaVersion || 1)) throw new Error('较旧的数据格式不能覆盖新版行程，请使用新版应用；原记录保留。');
              if (existing ? existing.updatedAt !== expected || trip.updatedAt <= String(existing.updatedAt) : expected !== null) throw new Error(TRIP_CONFLICT);
              const project = projectById(trip.id);
              let adoptSpec: number | undefined;
              if (args.planning != null) {
                const guard = z.object({ runId: z.string().min(1).max(100), revision: z.number().int().nonnegative() }).parse(args.planning);
                const run = store.planningRuns?.find(item => item.id === guard.runId);
                if (!commandId || !run || run.auxiliary || run.mode === 'auxiliary' || run.status === 'discarded' || run.revision !== guard.revision
                  || run.submission?.commandId !== commandId || run.submission.baseUpdatedAt !== expected
                  || (run.submission.review !== undefined && run.submission.review !== 'approved')
                  || !run.result || tripCommitFingerprint(run.result, expected) !== requestHash) {
                  throw new Error(PLANNING_COMMIT_CONFLICT);
                }
                if (existing) assertPlanningOrders(existing, trip);
                adoptSpec = previewPlanningSpec(project, planRevision(trip.id), trip.id, run);
              } else if (project && (!existing || !sameRequirement(trip.draft, existing.draft))) {
                throw new TripProjectError('trip_spec_invalid', '请先确认旅行需求，再通过规划或调整提交新方案。');
              }
              const history = advanceObjectHistory(objectHistory(trip.id, existing), trip);
              recordObjectHistory(trip.id, history);
              previewBindPlan(project, history.revision, adoptSpec);
              store.trips = [trip, ...store.trips.filter(item => item?.id !== trip.id)];
              if (commandId && requestHash) store.tripCommitReceipts = [...store.tripCommitReceipts || [], { commandId, tripId: trip.id, requestHash }];
              await persist(store);
              return trip;
            }
            if (command === 'delete_trip') {
              const id = z.string().min(1).parse(args.id);
              if (!store.trips.some(item => item?.id === id && item.updatedAt === args.expectedUpdatedAt)) throw new Error('行程已修改或删除，请重新打开后操作');
              retireTrip(id);
              await persist(store);
              return null;
            }
            throw new Error('不支持的操作');
          };
          reply(200, await mutate(action));
        } catch (error) {
          if (error instanceof DispatchCooldown) { reply(429, { error: { error: error.message, code: error.code, status: 429, dispatchState: 'not_admitted', retryAtMs: error.retryAtMs, retryAfter: Math.max(0, error.retryAtMs - Date.now()) } }); return; }
          if (error instanceof DispatchConflict) { reply(409, { error: { error: error.message, code: error.code, ...(error.notAdmitted ? { dispatchState: 'not_admitted' } : {}) } }); return; }
          if (error instanceof TripObjectConflict) { reply(409, { error: { error: error.message, code: error.code, scope: error.scope, retryable: false } }); return; }
          if (error instanceof TripProjectError) { reply(409, { error: { error: error.message, code: error.code, retryable: false } }); return; }
          if (error instanceof Error && 'code' in error && error.code === 'trip_scope_stale') { reply(409, { error: { error: error.message, code: error.code, retryable: false } }); return; }
          if (error instanceof z.ZodError) {
            const first = error.issues[0];
            const path = first?.path?.length ? first.path.join('.') : '请求数据';
            reply(400, { error: `数据校验未通过（${path}）：${first?.message || '格式不符合要求'}` });
            return;
          }
          reply(400, { error: error && typeof error === 'object' && 'status' in error ? { error: error instanceof Error ? error.message : '请求失败', status: error.status, retryAfter: (error as { retryAfter?: number }).retryAfter, retryAtMs: (error as { retryAtMs?: number }).retryAtMs } : error instanceof Error ? error.message : '请求失败' });
        }
      });
    },
  };
}
