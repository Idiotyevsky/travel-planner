import { XhsSettings } from './XhsSettings';
import { DianpingSettings } from './Dianping';
import { MemoryControl } from './TravelPreferences';
import SectionMasthead from './SectionMasthead';
import ModelPicker from './ModelPicker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BookmarkCheck, Check, CheckCircle2, Eye, EyeOff, Globe2, Hotel, KeyRound, LoaderCircle, LockKeyhole, LogIn, Map, Plus, RefreshCw, Save, Sparkles, Unplug, UserRound, Wifi, X } from 'lucide-react';
import type { Settings } from '../core/types';
import { modelsForProvider, parseModelList, type ModelOption } from '../core/models';
import {
  addMemoryTrait,
  COMPANION_PRESETS,
  IDENTITY_PRESETS,
  loadTravelerMemory,
  MEMORY_CATEGORY_LABELS,
  removeMemoryTrait, saveTravelerMemory, preferenceKey, traitMatch,
  updateTravelerProfile,
  type TravelerMemory,
} from '../core/traveler-memory';
import {
  canUseLlm,
  getProviderPreset,
  isLocalBaseUrl,
  normalizeBaseUrl,
  PROVIDER_PRESETS,
  type LlmProviderId,
  type SearchProviderId,
} from '../core/providers';
import { bridge, desktop, openExternal, request, saveSettings } from '../platform/bridge';
import { type MapState } from '../core/amap';
import { PlaceMap } from './RouteMap';
import { apiPolicies, type ApiPolicy } from '../core/api-usage';
import { ApiUsageHistory } from './ApiUsage';

type CtripSession = { status: 'not_connected' | 'unchecked' | 'saved' | 'signed_in' | 'signed_out' | 'needs_verification' | 'unknown'; checkedAt?: string | null; persistent: boolean; stale?: boolean };
const ctripStates: Record<CtripSession['status'], { label: string; detail: string }> = {
  not_connected: { label: '尚未登录', detail: '登录后查酒店会自动读取目标日期的会员实价。' },
  unchecked: { label: '检查中', detail: '正在确认携程登录状态。' },
  saved: { label: '上次已登录', detail: '已保存本机登录状态，可随时点「检查登录」确认。' },
  signed_in: { label: '已登录', detail: '携程已连通，查酒店会自动读取实时房型与折后价。' },
  signed_out: { label: '需要登录', detail: '当前未登录，请点下方打开携程重新登录。' },
  needs_verification: { label: '需要验证', detail: '携程需要安全验证，请在打开的窗口内完成。' },
  unknown: { label: '状态待确认', detail: '未能识别登录状态，可打开携程窗口确认。' },
};

const SEARCH_MODES: Array<{ id: SearchProviderId; label: string; detail: string }> = [
  { id: 'auto', label: '自动（推荐）', detail: '已填搜索密钥优先使用，否则自动使用默认公开搜索' },
  { id: 'bocha', label: '博查 Bocha', detail: '中文景点与攻略搜索更稳' },
  { id: 'tavily', label: 'Tavily', detail: '海外与多语种旅行搜索覆盖更好' },
];

export default function SettingsView({ settings, onSaved, notify }: { settings: Settings; onSaved: (settings: Settings) => void; notify: (message: string, error?: boolean) => void }) {
  const [group, setGroup] = useState<'model' | 'profile' | 'hotels' | 'maps'>('model');

  // Personal traveler profile & long-term memory state
  const [editingPreference, setEditingPreference] = useState('');
  const [preferenceDraft, setPreferenceDraft] = useState('');
  const [travelerMemory, setTravelerMemory] = useState<TravelerMemory>(() => loadTravelerMemory());
  const [homeCity, setHomeCity] = useState(() => loadTravelerMemory().profile.homeCity);
  const [identity, setIdentity] = useState(() => loadTravelerMemory().profile.identity);
  const [usualCompanion, setUsualCompanion] = useState(() => loadTravelerMemory().profile.usualCompanion);
  const [bio, setBio] = useState(() => loadTravelerMemory().profile.bio);
  const [newTraitText, setNewTraitText] = useState('');

  // Primary LLM slot state
  const initProvider: LlmProviderId = settings.provider || 'deepseek';
  const [provider, setProvider] = useState<LlmProviderId>(initProvider);
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl || getProviderPreset(initProvider).baseUrl);
  const [model, setModel] = useState(settings.model || getProviderPreset(initProvider).defaultModel);
  const [providerModels, setProviderModels] = useState<Record<string, string>>(settings.providerModels || {});
  const [models, setModels] = useState<ModelOption[]>(() => modelsForProvider(initProvider));
  const [modelSource, setModelSource] = useState<'live' | 'preset'>('preset');
  const [catalogState, setCatalogState] = useState(() => {
    const preset = getProviderPreset(initProvider);
    return preset.models.length
      ? `内置精选 ${preset.models.length} 款常用模型 · 填入密钥后自动同步账户列表`
      : '填写接口地址后可自动拉取可用模型列表';
  });
  const [loadingModels, setLoadingModels] = useState(false);
  const [apiKey, setKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [visible, setVisible] = useState(false);

  // Independent Fast / Advisor LLM slot state
  const initFastProvider: LlmProviderId = settings.fastProvider || initProvider;
  const [fastEnabled, setFastEnabled] = useState(Boolean(settings.fastEnabled));
  const [fastProvider, setFastProvider] = useState<LlmProviderId>(initFastProvider);
  const [fastBaseUrl, setFastBaseUrl] = useState(settings.fastBaseUrl || getProviderPreset(initFastProvider).baseUrl);
  const [fastModel, setFastModel] = useState(settings.fastModel || getProviderPreset(initFastProvider).defaultFastModel || getProviderPreset(initFastProvider).defaultModel);
  const [fastModels, setFastModels] = useState<ModelOption[]>(() => modelsForProvider(initFastProvider));
  const [fastModelSource, setFastModelSource] = useState<'live' | 'preset'>('preset');
  const [fastCatalogState, setFastCatalogState] = useState(() => {
    const preset = getProviderPreset(initFastProvider);
    return preset.models.length
      ? `内置精选 ${preset.models.length} 款常用模型 · 建议优先选择「轻量高速」档位`
      : '填写接口地址后可自动拉取可用模型列表';
  });
  const [loadingFastModels, setLoadingFastModels] = useState(false);
  const [fastApiKey, setFastApiKey] = useState('');
  const [clearFastKey, setClearFastKey] = useState(false);
  const [fastVisible, setFastVisible] = useState(false);

  const liveCatalogCache = useRef<Record<string, ModelOption[]>>({});
  const primaryFetchSeq = useRef(0);
  const fastFetchSeq = useRef(0);

  // Decoupled Web Search state
  const [searchEnabled, setSearch] = useState(settings.searchEnabled);
  const [searchProvider, setSearchProvider] = useState<SearchProviderId>(settings.searchProvider || 'auto');
  const [bochaKey, setBochaKey] = useState('');
  const [clearBochaKey, setClearBochaKey] = useState(false);
  const [tavilyKey, setTavilyKey] = useState('');
  const [clearTavilyKey, setClearTavilyKey] = useState(false);

  // API Policy & Maps & Ctrip
  const [apiPolicy, setApiPolicy] = useState<ApiPolicy>(settings.apiPolicy || 'balanced');
  const [amapKey, setAmap] = useState('');
  const [clearAmapKey, setClearAmap] = useState(false);
  const [amapJsKey, setAmapJsKey] = useState('');
  const [amapJsSecurity, setAmapJsSecurity] = useState('');
  const [clearAmapJs, setClearAmapJs] = useState(false);
  const [mapBusy, setMapBusy] = useState(false);
  const [mapCheck, setMapCheck] = useState<MapState>();
  const [jsCheck, setJsCheck] = useState<MapState>();
  const [mapPreview, setMapPreview] = useState(0);
  const [mapCheckedAt, setMapCheckedAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState(false);
  const [fastTested, setFastTested] = useState(false);
  const [ctrip, setCtrip] = useState<CtripSession>({ status: 'not_connected', persistent: true });
  const [ctripBusy, setCtripBusy] = useState<'check' | null>(null);
  const [ctripError, setCtripError] = useState('');
  const [ctripOpening, setCtripOpening] = useState(false);
  const inspectCtrip = useRef<() => Promise<void>>(async () => {});

  const primaryPreset = getProviderPreset(provider);
  const fastPreset = getProviderPreset(fastProvider);
  const savedKeysSet = new Set(settings.savedProviderKeys || (settings.hasKey ? [settings.provider || 'deepseek'] : []));
  const primaryHasSavedKey = savedKeysSet.has(provider) && !clearKey;
  const primaryRequiresKey = provider === 'custom' ? Boolean(baseUrl.trim() && !isLocalBaseUrl(baseUrl.trim())) : primaryPreset.requiresKey;
  const primaryConnected = !primaryRequiresKey || primaryHasSavedKey || Boolean(apiKey.trim());
  const primaryCanFetchModels = Boolean(normalizeBaseUrl(baseUrl) || primaryPreset.baseUrl)
    && (Boolean(primaryPreset.publicModelList) || primaryConnected);
  const fastHasSavedKey = (savedKeysSet.has(fastProvider) || (fastProvider === settings.fastProvider && Boolean(settings.hasFastKey))) && !clearFastKey;
  const fastRequiresKey = fastProvider === 'custom' ? Boolean(fastBaseUrl.trim() && !isLocalBaseUrl(fastBaseUrl.trim())) : fastPreset.requiresKey;
  const fastConnected = !fastRequiresKey || fastHasSavedKey || Boolean(fastApiKey.trim());
  const fastCanFetchModels = Boolean(normalizeBaseUrl(fastBaseUrl) || fastPreset.baseUrl)
    && (Boolean(fastPreset.publicModelList) || fastConnected);

  const fetchLiveModels = useCallback(async (
    slot: 'primary' | 'fast',
    opts: {
      targetProvider: LlmProviderId;
      targetBaseUrl: string;
      targetApiKey: string;
      silent?: boolean;
      force?: boolean;
    },
  ) => {
    const isFast = slot === 'fast';
    const preset = getProviderPreset(opts.targetProvider);
    const resolvedBase = normalizeBaseUrl(opts.targetBaseUrl) || preset.baseUrl;
    if (!resolvedBase) return;

    const cacheKey = `${opts.targetProvider}|${resolvedBase}`;
    if (!opts.force && liveCatalogCache.current[cacheKey]?.length) {
      const cached = liveCatalogCache.current[cacheKey];
      if (isFast) {
        setFastModels(cached);
        setFastModelSource('live');
        setFastCatalogState(`已从 ${preset.name} 实时同步 ${cached.length} 款可用模型`);
      } else {
        setModels(cached);
        setModelSource('live');
        setCatalogState(`已从 ${preset.name} 实时同步 ${cached.length} 款可用模型`);
      }
      return;
    }

    const seq = isFast ? ++fastFetchSeq.current : ++primaryFetchSeq.current;
    if (isFast) setLoadingFastModels(true);
    else setLoadingModels(true);

    try {
      const payload: Record<string, unknown> = {
        __provider: opts.targetProvider,
        __baseUrl: resolvedBase,
        ...(opts.targetApiKey.trim() ? { __apiKey: opts.targetApiKey.trim() } : {}),
        ...(isFast ? { __slot: 'fast' } : {}),
      };
      const list = parseModelList(await request('models', payload), opts.targetProvider);
      if ((isFast ? fastFetchSeq.current : primaryFetchSeq.current) !== seq) return;
      liveCatalogCache.current[cacheKey] = list;
      if (isFast) {
        setFastModels(list);
        setFastModelSource('live');
        setFastCatalogState(`已从 ${preset.name} 实时同步 ${list.length} 款可用模型`);
        setFastModel(prev => prev.trim() ? prev : (list[0]?.id || ''));
      } else {
        setModels(list);
        setModelSource('live');
        setCatalogState(`已从 ${preset.name} 实时同步 ${list.length} 款可用模型`);
        setModel(prev => prev.trim() ? prev : (list[0]?.id || ''));
      }
      if (!opts.silent) notify(`已从 ${preset.name} 同步 ${list.length} 款可用模型`);
    } catch (error) {
      if ((isFast ? fastFetchSeq.current : primaryFetchSeq.current) !== seq) return;
      const fallbackText = opts.targetProvider === 'ollama'
        ? `本机 Ollama 暂未启动，当前展示 ${preset.models.length} 款推荐本地模型`
        : preset.models.length
          ? `当前展示内置精选 ${preset.models.length} 款常用模型`
          : '暂未获取到模型列表，请核对接口地址与密钥后重试';
      if (isFast) {
        setFastModels(preset.models);
        setFastModelSource('preset');
        setFastCatalogState(fallbackText);
      } else {
        setModels(preset.models);
        setModelSource('preset');
        setCatalogState(fallbackText);
      }
      if (!opts.silent) {
        notify(error instanceof Error ? error.message : '该接口暂不支持自动拉取模型列表', true);
      }
    } finally {
      if ((isFast ? fastFetchSeq.current : primaryFetchSeq.current) === seq) {
        if (isFast) setLoadingFastModels(false);
        else setLoadingModels(false);
      }
    }
  }, [notify]);

  // Auto-sync live model catalog on mount and whenever Primary provider switches (if public or key exists).
  useEffect(() => {
    const preset = getProviderPreset(provider);
    const resolvedBase = normalizeBaseUrl(baseUrl) || preset.baseUrl;
    const canAuto = Boolean(resolvedBase) && (Boolean(preset.publicModelList) || primaryHasSavedKey || !primaryRequiresKey);
    if (canAuto) {
      void fetchLiveModels('primary', {
        targetProvider: provider,
        targetBaseUrl: resolvedBase,
        targetApiKey: apiKey,
        silent: true,
      });
    } else {
      setModels(preset.models);
      setModelSource('preset');
      setCatalogState(
        preset.models.length
          ? `内置精选 ${preset.models.length} 款常用模型 · 填入密钥后自动同步账户全部模型`
          : '填写上方接口地址后，点右侧「同步账户模型」自动拉取',
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, primaryHasSavedKey]);

  // Auto-sync live model catalog when Fast slot is opened or its provider switches.
  useEffect(() => {
    if (!fastEnabled) return;
    const preset = getProviderPreset(fastProvider);
    const resolvedBase = normalizeBaseUrl(fastBaseUrl) || preset.baseUrl;
    const canAuto = Boolean(resolvedBase) && (Boolean(preset.publicModelList) || fastHasSavedKey || !fastRequiresKey);
    if (canAuto) {
      void fetchLiveModels('fast', {
        targetProvider: fastProvider,
        targetBaseUrl: resolvedBase,
        targetApiKey: fastApiKey,
        silent: true,
      });
    } else {
      setFastModels(preset.models);
      setFastModelSource('preset');
      setFastCatalogState(
        preset.models.length
          ? `内置精选 ${preset.models.length} 款常用模型 · 建议优先选择「轻量高速」档位`
          : '填写上方接口地址后，点右侧「同步账户模型」自动拉取',
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fastEnabled, fastProvider, fastHasSavedKey]);

  useEffect(() => {
    if (!desktop) return;
    let active = true, checking = false, checkAgain = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe: (() => void)[] = [];
    const inspect = async () => {
      if (!active) return;
      if (checking) { checkAgain = true; return; }
      checking = true; setCtripBusy('check'); setCtripError('');
      try {
        const value = await bridge<CtripSession>('get_ctrip_session', { check: true });
        if (active) setCtrip(value);
      } catch (error) { if (active) setCtripError(error instanceof Error ? error.message : '暂时无法检查登录，请打开携程确认。'); }
      finally { checking = false; if (active) { setCtripBusy(null); if (checkAgain) { checkAgain = false; void inspect(); } } }
    };
    inspectCtrip.current = inspect;
    const schedule = () => { clearTimeout(timer); timer = setTimeout(() => void inspect(), 600); };
    window.addEventListener('focus', schedule);
    void import('@tauri-apps/api/event').then(api => api.listen('ctrip-login-closed', schedule)).then(stop => { if (active) unsubscribe.push(stop); else stop(); }).catch(() => {});
    void import('@tauri-apps/api/window').then(api => api.getCurrentWindow().onFocusChanged(event => { if (event.payload) schedule(); })).then(stop => { if (active) unsubscribe.push(stop); else stop(); }).catch(() => {});
    void bridge<CtripSession>('get_ctrip_session', { check: false }).then(value => {
      if (!active) return;
      if (!checking) setCtrip(value);
      if (value.status !== 'not_connected') void inspect();
    }).catch(() => { if (active) setCtripError('暂时无法读取登录状态，可打开携程确认。'); });
    return () => { active = false; clearTimeout(timer); window.removeEventListener('focus', schedule); unsubscribe.forEach(stop => stop()); inspectCtrip.current = async () => {}; };
  }, []);

  async function connectCtrip(action: 'open' | 'check') {
    if (action === 'check') { await inspectCtrip.current(); return; }
    setCtripOpening(true); setCtripError('');
    try {
      await bridge('open_ctrip_login');
    } catch (error) { setCtripError(error instanceof Error ? error.message : '携程连接失败，请稍后重试'); }
    finally { setCtripOpening(false); }
  }

  function selectPrimaryProvider(nextId: LlmProviderId) {
    const updatedMap = { ...providerModels, [provider]: model };
    setProviderModels(updatedMap);
    const preset = getProviderPreset(nextId);
    setProvider(nextId);
    setBaseUrl(preset.baseUrl);
    setModel(updatedMap[nextId] || preset.defaultModel);
    setModels(preset.models);
    setModelSource('preset');
    setKey('');
    setClearKey(false);
    setTested(false);
  }

  function selectFastProvider(nextId: LlmProviderId) {
    const preset = getProviderPreset(nextId);
    setFastProvider(nextId);
    setFastBaseUrl(preset.baseUrl);
    setFastModel(providerModels[`fast:${nextId}`] || preset.defaultFastModel || preset.defaultModel);
    setFastModels(preset.models);
    setFastModelSource('preset');
    setFastApiKey('');
    setClearFastKey(false);
    setFastTested(false);
  }

  async function persistConnections() {
    const nextProviderModels = {
      ...providerModels,
      [provider]: model.trim(),
      ...(fastEnabled && fastModel.trim() ? { [`fast:${fastProvider}`]: fastModel.trim() } : {}),
    };
    const next = await saveSettings(
      {
        provider,
        baseUrl: normalizeBaseUrl(baseUrl) || undefined,
        model: model.trim(),
        providerModels: nextProviderModels,
        fastEnabled,
        fastProvider: fastEnabled ? fastProvider : undefined,
        fastBaseUrl: fastEnabled ? (normalizeBaseUrl(fastBaseUrl) || undefined) : undefined,
        fastModel: fastEnabled ? fastModel.trim() : undefined,
        searchEnabled,
        searchProvider,
        apiPolicy,
      },
      apiKey,
      amapKey,
      clearKey,
      clearAmapKey,
      { amapJsKey, amapJsSecurity, clearAmapJs },
      { fastApiKey, clearFastKey, bochaKey, clearBochaKey, tavilyKey, clearTavilyKey },
    );
    setProviderModels(nextProviderModels);
    onSaved(next);
    setKey(''); setFastApiKey(''); setBochaKey(''); setTavilyKey(''); setAmap('');
    setClearKey(false); setClearFastKey(false); setClearBochaKey(false); setClearTavilyKey(false); setClearAmap(false);
    setAmapJsKey(''); setAmapJsSecurity(''); setClearAmapJs(false);
    return next;
  }

  async function refreshModels(slot: 'primary' | 'fast' = 'primary') {
    if (slot === 'fast') {
      await fetchLiveModels('fast', {
        targetProvider: fastProvider,
        targetBaseUrl: fastBaseUrl,
        targetApiKey: fastApiKey,
        silent: false,
        force: true,
      });
    } else {
      await fetchLiveModels('primary', {
        targetProvider: provider,
        targetBaseUrl: baseUrl,
        targetApiKey: apiKey,
        silent: false,
        force: true,
      });
    }
  }

  function resetMapCheck() { setMapCheck(undefined); setJsCheck(undefined); setMapPreview(0); setMapCheckedAt(''); }
  async function checkMaps() {
    setMapBusy(true); resetMapCheck();
    try {
      const next = await persistConnections();
      setMapCheckedAt(new Date().toLocaleString('zh-CN', { hour12: false }));
      if (next.hasAmapJsKey && next.hasAmapJsSecurity) { setJsCheck({ phase: 'loading', message: '正在加载测试地图…' }); setMapPreview(value => value + 1 || 1); }
      else setJsCheck({ phase: 'error', message: '交互地图尚未配齐，请填写 JS API Key 和对应的安全密钥。' });
      if (next.hasAmapKey) {
        setMapCheck({ phase: 'loading', message: '正在查询公开测试地点…' });
        try {
          const result = await request('amap_poi', { keywords: '天安门', city: '北京' }) as { pois?: unknown[] };
          setMapCheck(result.pois?.length ? { phase: 'ready', message: '地点查询正常' } : { phase: 'error', message: '服务已响应，但测试地点没有结果，请检查查询权限。' });
        } catch (error) { setMapCheck({ phase: 'error', message: error instanceof Error ? error.message : '地点查询未完成' }); }
      } else setMapCheck({ phase: 'error', message: '尚未保存 Web 服务 Key，自动定位暂不可用。' });
    } catch (error) { notify(error instanceof Error ? error.message : '地图配置保存失败', true); }
    finally { setMapBusy(false); }
  }

  async function save(testTarget: 'none' | 'primary' | 'fast' = 'none') {
    if (!model.trim()) { notify('请填写或选择主规划模型 ID', true); return; }
    if (!normalizeBaseUrl(baseUrl) && !primaryPreset.baseUrl) { notify('请填写有效的接口地址（Base URL）', true); return; }
    if (fastEnabled && !fastModel.trim()) { notify('已开启轻量模型分工，请填写轻量模型 ID', true); return; }
    setBusy(true);
    if (testTarget === 'primary') setTested(false);
    if (testTarget === 'fast') setFastTested(false);
    try {
      const next = await persistConnections();
      if (testTarget === 'primary') {
        if (!canUseLlm(next, 'primary')) throw new Error(`请先填写 ${primaryPreset.name} 的 API Key`);
        const probe: Record<string, unknown> = {
          model: next.model,
          messages: [{ role: 'user', content: '回复 OK' }],
          stream: false,
          max_tokens: 16,
          ...(primaryPreset.supportsThinking ? { thinking: { type: 'disabled' } } : {}),
        };
        await request('chat', probe);
        setTested(true);
        notify(`主规划模型（${primaryPreset.name} · ${next.model}）连接成功`);
      } else if (testTarget === 'fast') {
        if (!canUseLlm(next, 'fast')) throw new Error(`请先填写轻量模型（${fastPreset.name}）的 API Key`);
        const probe: Record<string, unknown> = {
          __slot: 'fast',
          model: next.fastModel || next.model,
          messages: [{ role: 'user', content: '回复 OK' }],
          stream: false,
          max_tokens: 16,
          ...(fastPreset.supportsThinking ? { thinking: { type: 'disabled' } } : {}),
        };
        await request('chat', probe);
        setFastTested(true);
        notify(`轻量/顾问模型（${fastPreset.name} · ${next.fastModel}）连接成功`);
      } else {
        notify('模型与搜索设置已保存');
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : '保存失败', true);
    } finally {
      setBusy(false);
    }
  }

  function saveProfile() {
    const next = updateTravelerProfile(travelerMemory, {
      homeCity: homeCity.trim(),
      identity: identity.trim(),
      usualCompanion: usualCompanion.trim(),
      bio: bio.trim(),
    });
    setTravelerMemory(next);
    notify('旅行档案已保存');
  }

  function addProfileTrait() {
    const trimmed = newTraitText.trim();
    if (!trimmed) return;
    if (trimmed.length<2) return notify('偏好至少需要两个字',true);
    if (travelerMemory.traits.length>=30 && !traitMatch(travelerMemory.traits,trimmed)) return notify('已保存 30 条偏好，请先整理旧记录。',true);
    const next = addMemoryTrait(travelerMemory, { category: 'general', text: trimmed });
    setTravelerMemory(next);
    setNewTraitText('');
  }

  function removeProfileTrait(id: string) {
    setTravelerMemory(prev => removeMemoryTrait(prev, id));
  }

  return <div className="settings-page">
    <SectionMasthead title="设置"/>
    <div className="release-filters" role="group" aria-label="设置类别">
      {([['model', '模型与搜索'], ['profile', '我的档案'], ['hotels', '平台连接'], ['maps', '地图']] as const).map(([id, title]) =>
        <button type="button" key={id} aria-pressed={group === id} onClick={() => setGroup(id)}>{title}</button>)}
    </div>

    <section className="settings-card" hidden={group !== 'model'}>
      <div className="settings-section-title">
        <span><KeyRound size={21}/></span>
        <div>
          <h2>主规划模型 · {primaryPreset.name}</h2>
          <p>{primaryPreset.tagline}</p>
        </div>
        <span className={`connection-badge ${primaryConnected ? 'connected' : ''}`}>
          {primaryConnected ? <CheckCircle2 size={13}/> : <Unplug size={13}/>}
          {!primaryRequiresKey ? '本机免密钥' : primaryHasSavedKey ? '已配置密钥' : '待填密钥'}
        </span>
      </div>

      <div className="provider-preset-grid" role="radiogroup" aria-label="选择主模型服务商">
        {PROVIDER_PRESETS.map(item => {
          const active = provider === item.id;
          const hasSaved = savedKeysSet.has(item.id);
          return (
            <button
              type="button"
              key={item.id}
              className={`provider-chip ${active ? 'is-active' : ''}`}
              aria-pressed={active}
              onClick={() => selectPrimaryProvider(item.id)}
            >
              <span>{item.name}</span>
              {hasSaved && <i className="provider-key-dot" title="已保存密钥" aria-hidden="true" />}
            </button>
          );
        })}
      </div>

      <div className="settings-two-col">
        <label className="field">
          <span>接口地址（Base URL）</span>
          <input
            type="url"
            value={baseUrl}
            onChange={e => { setBaseUrl(e.target.value); setTested(false); }}
            placeholder={primaryPreset.baseUrl || 'https://your-gateway.example/v1'}
          />
        </label>
        <label className="field">
          <span>API Key{!primaryRequiresKey ? '（本机服务可留空）' : ''}</span>
          <div className="password-field">
            <input
              type={visible ? 'text' : 'password'}
              autoComplete="off"
              spellCheck={false}
              value={apiKey}
              onChange={event => { setKey(event.target.value); setClearKey(false); setTested(false); }}
              onBlur={() => {
                if (apiKey.trim().length >= 12) {
                  void fetchLiveModels('primary', {
                    targetProvider: provider,
                    targetBaseUrl: baseUrl,
                    targetApiKey: apiKey,
                    silent: true,
                    force: true,
                  });
                }
              }}
              placeholder={primaryHasSavedKey ? `已保存 ${primaryPreset.name} 密钥，留空则保持不变` : primaryPreset.keyPlaceholder}
            />
            <button type="button" className="icon-button" aria-label={visible ? '隐藏密钥' : '显示密钥'} onClick={() => setVisible(!visible)}>
              {visible ? <EyeOff size={17}/> : <Eye size={17}/>}
            </button>
          </div>
        </label>
      </div>

      <ModelPicker
        slot="primary"
        provider={provider}
        value={model}
        models={models}
        source={modelSource}
        statusText={catalogState}
        loading={loadingModels}
        canRefresh={primaryCanFetchModels}
        onChange={nextId => { setModel(nextId); setTested(false); }}
        onRefresh={() => void refreshModels('primary')}
      />

      {primaryHasSavedKey && (
        <label className="check-label muted">
          <input type="checkbox" checked={clearKey} onChange={event => setClearKey(event.target.checked)}/>
          清除已保存的 {primaryPreset.name} 密钥
        </label>
      )}

      {/* Independent Fast / Advisor Model Slot */}
      <div className="fast-slot-box">
        <div className="toggle-row" onClick={() => setFastEnabled(v => !v)}>
          <span>
            <Sparkles size={18}/>
            <span>
              <strong>单独配置快捷模型</strong>
              <small>用于旅行顾问、景点推荐、心旅室与路线初稿；关闭则统一使用主模型</small>
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={fastEnabled}
            aria-label="独立配置轻量 / 顾问模型（双模型分工）"
            className={`med-switch ${fastEnabled ? 'is-on' : ''}`}
            onClick={e => { e.stopPropagation(); setFastEnabled(v => !v); }}
          >
            <span className="med-switch-thumb" aria-hidden="true" />
          </button>
        </div>

        {fastEnabled && (
          <div className="fast-slot-body">
            <div className="provider-preset-grid" role="radiogroup" aria-label="选择轻量模型服务商">
              {PROVIDER_PRESETS.map(item => {
                const active = fastProvider === item.id;
                return (
                  <button
                    type="button"
                    key={item.id}
                    className={`provider-chip ${active ? 'is-active' : ''}`}
                    aria-pressed={active}
                    onClick={() => selectFastProvider(item.id)}
                  >
                    <span>{item.name}</span>
                    {savedKeysSet.has(item.id) && <i className="provider-key-dot" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>

            <div className="settings-two-col">
              <label className="field">
                <span>轻量模型 Base URL</span>
                <input
                  type="url"
                  value={fastBaseUrl}
                  onChange={e => { setFastBaseUrl(e.target.value); setFastTested(false); }}
                  placeholder={fastPreset.baseUrl || 'https://your-gateway.example/v1'}
                />
              </label>
              <label className="field">
                <span>轻量模型 API Key{!fastRequiresKey ? '（本机可留空）' : ''}</span>
                <div className="password-field">
                  <input
                    type={fastVisible ? 'text' : 'password'}
                    autoComplete="off"
                    spellCheck={false}
                    value={fastApiKey}
                    onChange={e => { setFastApiKey(e.target.value); setClearFastKey(false); setFastTested(false); }}
                    onBlur={() => {
                      if (fastApiKey.trim().length >= 12) {
                        void fetchLiveModels('fast', {
                          targetProvider: fastProvider,
                          targetBaseUrl: fastBaseUrl,
                          targetApiKey: fastApiKey,
                          silent: true,
                          force: true,
                        });
                      }
                    }}
                    placeholder={fastHasSavedKey ? `已复用或保存 ${fastPreset.name} 密钥，留空保持不变` : fastPreset.keyPlaceholder}
                  />
                  <button type="button" className="icon-button" aria-label={fastVisible ? '隐藏密钥' : '显示密钥'} onClick={() => setFastVisible(!fastVisible)}>
                    {fastVisible ? <EyeOff size={17}/> : <Eye size={17}/>}
                  </button>
                </div>
              </label>
            </div>

            <ModelPicker
              slot="fast"
              provider={fastProvider}
              value={fastModel}
              models={fastModels}
              source={fastModelSource}
              statusText={fastCatalogState}
              loading={loadingFastModels}
              canRefresh={fastCanFetchModels}
              onChange={nextId => { setFastModel(nextId); setFastTested(false); }}
              onRefresh={() => void refreshModels('fast')}
            />

            <div className="fast-slot-actions">
              <button type="button" className="secondary small" disabled={busy} onClick={() => void save('fast')}>
                {fastTested ? <Check size={14}/> : <Wifi size={14}/>}
                {fastTested ? '快捷模型已连通' : '测试快捷模型'}
              </button>
              {fastHasSavedKey && (
                <label className="check-label muted">
                  <input type="checkbox" checked={clearFastKey} onChange={e => setClearFastKey(e.target.checked)}/>
                  清除该模型密钥
                </label>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Decoupled Web Search Section */}
      <div className="search-config-box">
        <div className="toggle-row" onClick={() => setSearch(v => !v)}>
          <span>
            <Globe2 size={18}/>
            <span>
              <strong>联网查询旅行资料</strong>
              <small>住宿统一查询携程；门票优先查询官方渠道</small>
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={searchEnabled}
            aria-label="联网查询旅行资料"
            className={`med-switch ${searchEnabled ? 'is-on' : ''}`}
            onClick={e => { e.stopPropagation(); setSearch(v => !v); }}
          >
            <span className="med-switch-thumb" aria-hidden="true" />
          </button>
        </div>

        {searchEnabled && (
          <div className="search-provider-panel">
            <div className="search-mode-pills" role="radiogroup" aria-label="联网搜索通道">
              {SEARCH_MODES.map(mode => (
                <button
                  type="button"
                  key={mode.id}
                  className={`provider-chip ${searchProvider === mode.id ? 'is-active' : ''}`}
                  aria-pressed={searchProvider === mode.id}
                  onClick={() => setSearchProvider(mode.id)}
                >
                  {mode.label}
                </button>
              ))}
            </div>
            <p className="form-note">
              {SEARCH_MODES.find(m => m.id === searchProvider)?.detail}
            </p>
            {(searchProvider === 'bocha' || searchProvider === 'auto') && (
              <label className="field">
                <span>博查 Bocha API Key（可选 · 中文旅游搜索推荐）{settings.hasBochaKey && !clearBochaKey ? ' · 已保存' : ''}</span>
                <input
                  type="password"
                  autoComplete="off"
                  value={bochaKey}
                  onChange={e => { setBochaKey(e.target.value); setClearBochaKey(false); }}
                  placeholder={settings.hasBochaKey && !clearBochaKey ? '已保存，留空则保持不变' : '选填，留空将使用默认公开搜索'}
                />
                {settings.hasBochaKey && (
                  <label className="check-label muted">
                    <input type="checkbox" checked={clearBochaKey} onChange={e => setClearBochaKey(e.target.checked)}/>
                    清除博查密钥
                  </label>
                )}
              </label>
            )}
            {(searchProvider === 'tavily' || searchProvider === 'auto') && (
              <label className="field">
                <span>Tavily API Key（可选 · 全球通用搜索）{settings.hasTavilyKey && !clearTavilyKey ? ' · 已保存' : ''}</span>
                <input
                  type="password"
                  autoComplete="off"
                  value={tavilyKey}
                  onChange={e => { setTavilyKey(e.target.value); setClearTavilyKey(false); }}
                  placeholder={settings.hasTavilyKey && !clearTavilyKey ? '已保存，留空则保持不变' : '选填，tvly-...'}
                />
                {settings.hasTavilyKey && (
                  <label className="check-label muted">
                    <input type="checkbox" checked={clearTavilyKey} onChange={e => setClearTavilyKey(e.target.checked)}/>
                    清除 Tavily 密钥
                  </label>
                )}
              </label>
            )}
          </div>
        )}
      </div>

      <div className="api-policy">
        <h3>规划深度</h3>
        <p>统一控制景点调研、规划与复核。节约模式在本机检查时间，常规和深入模式还可联网补查、试算调整。</p>
        <div className="api-policy-options" role="radiogroup" aria-label="规划深度">
          {(Object.keys(apiPolicies) as ApiPolicy[]).map(key => (
            <label key={key} className={apiPolicy === key ? 'selected' : ''}>
              <input type="radio" name="api-policy" value={key} checked={apiPolicy === key} onChange={() => setApiPolicy(key)}/>
              <span>
                <strong>{apiPolicies[key].label}{key === 'balanced' ? ' · 推荐' : ''}</strong>
                <small>最多 {apiPolicies[key].modelCalls} 次思考 · {apiPolicies[key].serviceCalls} 次查证</small>
              </span>
            </label>
          ))}
        </div>
      </div>
      {import.meta.env.DEV && <ApiUsageHistory/>}
    </section>

    <section className="settings-card profile-settings" hidden={group !== 'profile'}>
      <div className="settings-section-title">
        <span><UserRound size={21}/></span>
        <div>
          <h2>我的旅行档案</h2>
          <p>档案保存在本机。心旅室普通对话和城市探索会将档案发送给所选模型。</p>
        </div>
      </div>

      <div className="settings-two-col">
        <label className="field">
          <span>常驻城市（新建旅行自动设为出发地）</span>
          <input
            type="text"
            maxLength={40}
            value={homeCity}
            onChange={e => setHomeCity(e.target.value)}
            placeholder="例如：上海、北京、成都"
          />
        </label>
        <label className="field">
          <span>当前身份 / 生活状态（可点下方快捷选项，也可手填）</span>
          <input
            type="text"
            maxLength={40}
            value={identity}
            onChange={e => setIdentity(e.target.value)}
            placeholder="例如：职场上班族、在校学生、自由职业"
          />
        </label>
      </div>

      <div className="profile-chip-group">
        <span className="profile-chip-label">快捷身份：</span>
        <div className="profile-chips">
          {IDENTITY_PRESETS.map(item => (
            <button
              type="button"
              key={item}
              className={`provider-chip ${identity === item ? 'is-active' : ''}`}
              onClick={() => setIdentity(identity === item ? '' : item)}
            >
              {item}
            </button>
          ))}
        </div>
      </div>

      <div className="profile-chip-group">
        <span className="profile-chip-label">常见同行方式：</span>
        <div className="profile-chips">
          {COMPANION_PRESETS.map(item => (
            <button
              type="button"
              key={item}
              className={`provider-chip ${usualCompanion === item ? 'is-active' : ''}`}
              onClick={() => setUsualCompanion(usualCompanion === item ? '' : item)}
            >
              {item}
            </button>
          ))}
        </div>
      </div>

      <label className="field">
        <span>一句话旅行底色（选填）</span>
        <textarea
          rows={2}
          maxLength={180}
          value={bio}
          onChange={e => setBio(e.target.value)}
          placeholder="例如：平时节奏太快，出门喜欢睡到自然醒、逛早市菜市场，对网红排队店无感。"
        />
      </label>

      <div className="profile-save-row">
        <button type="button" className="primary" onClick={saveProfile}>
          <Save size={15}/> 保存我的档案
        </button>
      </div>

      <div className="profile-memory-section">
        <div className="profile-memory-head">
          <h3><BookmarkCheck size={16}/> 长期旅行记忆（{travelerMemory.traits.length}）</h3>
          <MemoryControl memory={travelerMemory} change={setTravelerMemory}/>
        </div>

        {travelerMemory.traits.length > 0 ? (
          <ul className="profile-memory-grid">
            {travelerMemory.traits.map(trait => (
              <li key={trait.id}>
                <span>
                  <em>{MEMORY_CATEGORY_LABELS[trait.category]}</em>
                  {editingPreference===trait.id ? <input value={preferenceDraft} maxLength={90} aria-label="修改偏好" onChange={e=>setPreferenceDraft(e.target.value)}/> : trait.text}
                  <small>{trait.evidence || (trait.source === 'auto' ? '自动记住' : '手动添加')}{trait.lastUsedAt ? ' · 上次沿用 '+trait.lastUsedAt.slice(0,10) : ''}</small>
                </span>
                <div className="pref-actions">
                  {editingPreference===trait.id ? <>
                    <button type="button" onClick={()=>{
                      const text=preferenceDraft.trim();
                      if(text.length<2 || traitMatch(travelerMemory.traits.filter(t=>t.id!==trait.id),text))return notify('偏好太短或已有同类记录。',true);
                      setTravelerMemory(saveTravelerMemory({...travelerMemory,traits:travelerMemory.traits.map(t=>t.id!==trait.id?t:{
                        id:'mem-'+crypto.randomUUID(),category:'general',key:preferenceKey(text),text,source:'manual',tier:trait.tier,evidence:'手动编辑',savedAt:new Date().toISOString()
                      })}));
                      setEditingPreference('');
                    }}>保存</button>
                    <button type="button" onClick={()=>setEditingPreference('')}>取消</button>
                  </> : <>
                    <button type="button" onClick={()=>{setEditingPreference(trait.id);setPreferenceDraft(trait.text);}}>编辑</button>
                    <button type="button" title="标记后，规划时会明确提示模型优先遵守" aria-pressed={trait.tier==='hard'} onClick={()=>{
                      setTravelerMemory(saveTravelerMemory({...travelerMemory,traits:travelerMemory.traits.map(t=>t.id!==trait.id?t:{...t,tier:t.tier==='hard'?'preference':'hard'})}));
                    }}>{trait.tier==='hard'?'已设为底线':'设为底线'}</button>
                  </>}
                </div>
                <button type="button" aria-label={`移除 ${trait.text}`} onClick={() => removeProfileTrait(trait.id)}>
                  <X size={13}/>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="form-note">还没有保存的偏好。可以在下方添加，也可以在心旅室确认保存。</p>
        )}

        <form
          className="profile-memory-add"
          onSubmit={e => {
            e.preventDefault();
            addProfileTrait();
          }}
        >
          <input
            type="text"
            maxLength={80}
            value={newTraitText}
            onChange={e => setNewTraitText(e.target.value)}
            placeholder="手动添一条长期偏好，例如：住处必须安静隔音好…"
          />
          <button type="submit" className="secondary small" disabled={!newTraitText.trim()}>
            <Plus size={14}/> 添加
          </button>
        </form>
      </div>
    </section>

    <section className="settings-card ctrip-settings" hidden={group !== 'hotels'}>
      <div className="settings-section-title"><span><Hotel size={21}/></span><div><h2>携程账号</h2><p>登录后查酒店会自动读取目标日期实价，登录态仅保存在本机。</p></div><span className={`connection-badge ${desktop && ctrip.status === 'signed_in' && !ctrip.stale && ctripBusy !== 'check' ? 'connected' : ''}`} role="status">{!desktop ? '桌面版可用' : ctripBusy === 'check' ? '检查中…' : ctrip.status === 'signed_in' && ctrip.stale ? '上次已登录' : ctripStates[ctrip.status].label}</span></div>
      <div className="ctrip-session-summary"><div className="ctrip-session-icon"><LockKeyhole size={23}/></div><div><strong>{desktop && ctrip.status === 'signed_in' && !ctrip.stale ? '携程已登录' : '登录一次，查酒店自动使用'}</strong><p>{desktop ? ctripBusy === 'check' ? '正在确认携程登录状态…' : ctripStates[ctrip.status].detail : '请在 Windows 桌面端登录携程账号。'}</p>{ctrip.checkedAt && <small>上次检查：{new Date(Number(ctrip.checkedAt) * 1000).toLocaleString('zh-CN', { hour12: false })}</small>}</div></div>
      <div className="ctrip-session-actions"><button className="primary" disabled={!desktop || ctripOpening} onClick={() => void connectCtrip('open')}>{ctripOpening ? <LoaderCircle size={16} className="spin"/> : <LogIn size={16}/>}打开携程并登录</button><button className="secondary" disabled={!desktop || ctripBusy !== null || ctripOpening} onClick={() => void connectCtrip('check')}>{ctripBusy === 'check' ? <LoaderCircle size={16} className="spin"/> : <RefreshCw size={16}/>}检查登录</button></div>
      {ctripError && <p className="ctrip-session-error" role="alert">{ctripError}</p>}
    </section>

    {group==='hotels' && <><DianpingSettings/><XhsSettings/></>}
    <section className="settings-card amap-settings" hidden={group !== 'maps'}>
      <div className="settings-section-title"><span><Map size={21}/></span><div><h2>高德地图 <small>可选</small></h2><p>用于地点定位、路线耗时、实景图与天气。</p></div></div>
      <div className="map-config-section"><div className="map-config-heading"><div><h3>地点与路线</h3><p>查询景点位置、步行/打车耗时与实景照片。</p></div><span className={`connection-badge ${settings.hasAmapKey && !clearAmapKey ? 'connected' : ''}`}>{settings.hasAmapKey && !clearAmapKey ? '已保存' : '未配置'}</span></div>
        <label className="field"><span>Web 服务 Key</span><input type="password" autoComplete="off" spellCheck={false} value={amapKey} onChange={event => { setAmap(event.target.value); setClearAmap(false); resetMapCheck(); }} placeholder={settings.hasAmapKey && !clearAmapKey ? '已保存，留空保持不变' : '填写高德 Web 服务 Key'}/></label>
        {settings.hasAmapKey && <label className="check-label muted"><input type="checkbox" checked={clearAmapKey} onChange={event => { setClearAmap(event.target.checked); resetMapCheck(); }}/>清除 Web 服务 Key</label>}
      </div>
      <div className="map-config-section"><div className="map-config-heading"><div><h3>交互地图</h3><p>配置后可在应用内直接拖动、缩放地图。</p></div><span className={`connection-badge ${settings.hasAmapJsKey && settings.hasAmapJsSecurity && !clearAmapJs ? 'connected' : ''}`}>{clearAmapJs ? '待清除' : settings.hasAmapJsKey && settings.hasAmapJsSecurity ? '已保存' : settings.hasAmapJsKey || settings.hasAmapJsSecurity ? '未填完' : '未配置'}</span></div>
        <label className="field"><span>Web端（JS API）Key</span><input type="password" autoComplete="off" spellCheck={false} value={amapJsKey} onChange={event => { setAmapJsKey(event.target.value); setClearAmapJs(false); resetMapCheck(); }} placeholder={settings.hasAmapJsKey && !clearAmapJs ? '已保存，留空保持不变' : '填写高德 Web端 Key'}/></label>
        <label className="field"><span>安全密钥</span><input type="password" autoComplete="off" spellCheck={false} value={amapJsSecurity} onChange={event => { setAmapJsSecurity(event.target.value); setClearAmapJs(false); resetMapCheck(); }} placeholder={settings.hasAmapJsSecurity && !clearAmapJs ? '已保存，留空保持不变' : '填写对应的安全密钥'}/></label>
        {(settings.hasAmapJsKey || settings.hasAmapJsSecurity) && <label className="check-label muted"><input type="checkbox" checked={clearAmapJs} onChange={event => { setClearAmapJs(event.target.checked); resetMapCheck(); }}/>清除交互地图配置</label>}
      </div>
      <div className="map-check-actions"><button className="primary" disabled={mapBusy || busy} onClick={() => void checkMaps()}>{mapBusy ? <LoaderCircle size={16} className="spin"/> : <Map size={16}/>}{mapBusy ? '正在检查地图…' : '保存并检查地图'}</button><button className="text-button" onClick={() => openExternal('https://console.amap.com/').catch(() => notify('无法打开高德开放平台，请检查默认浏览器。', true))}>前往高德开放平台</button></div>
      {(mapCheck || jsCheck) && <div className="map-check-results" aria-live="polite">
        {mapCheck && <p className={`map-check-row ${mapCheck.phase}`}><strong>地点查询</strong><span>{mapCheck.message}</span></p>}
        {jsCheck && <p className={`map-check-row ${jsCheck.phase}`}><strong>交互地图</strong><span>{jsCheck.message}</span></p>}
        {mapCheckedAt && <small>最近检查：{mapCheckedAt}</small>}
      </div>}
      {mapPreview > 0 && <div className="settings-map-preview"><PlaceMap key={mapPreview} markers={[{ key: 'check', name: '天安门', order: 1, category: 'sight', place: { id: 'check', provider: 'amap', coordinateSystem: 'gcj02', name: '天安门', address: '北京市东城区', city: '北京', longitude: 116.397428, latitude: 39.90923 } }]} onState={setJsCheck}/></div>}
    </section>

    <div className="settings-actions" hidden={group === 'profile'}>
      <button className="secondary" disabled={busy} onClick={() => void save('none')}><Save size={16}/>保存设置</button>
      <button className="primary" disabled={busy} onClick={() => void save('primary')}>
        {busy ? <LoaderCircle size={16} className="spin"/> : tested ? <Check size={16}/> : <Wifi size={16}/>}
        {busy ? '正在测试连接…' : tested ? '主模型连接正常' : '保存并测试主模型'}
      </button>
    </div>
  </div>;
}
