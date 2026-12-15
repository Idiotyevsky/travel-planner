import { useEffect, useMemo, useState } from 'react';
import { Check, LoaderCircle, RefreshCw, Search, Sparkles, X } from 'lucide-react';
import {
  formatContextLength,
  inferModelTier,
  inferModelVendor,
  prettifyModelName,
  TIER_LABELS,
  type ModelOption,
} from '../core/models';
import type { LlmProviderId, LlmSlot, ModelTier } from '../core/providers';

type FilterMode = 'all' | 'recommended' | ModelTier | `vendor:${string}`;

const INITIAL_VISIBLE_LIMIT = 60;
const VISIBLE_STEP = 60;

export default function ModelPicker({
  slot,
  provider,
  value,
  models,
  source,
  statusText,
  loading,
  canRefresh,
  onChange,
  onRefresh,
}: {
  slot: LlmSlot;
  provider: LlmProviderId;
  value: string;
  models: ModelOption[];
  source: 'live' | 'preset';
  statusText: string;
  loading: boolean;
  canRefresh: boolean;
  onChange: (modelId: string) => void;
  onRefresh: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_LIMIT);

  // Reset search/filter cleanly when switching providers.
  useEffect(() => {
    setQuery('');
    setFilter('all');
    setVisibleLimit(INITIAL_VISIBLE_LIMIT);
  }, [provider]);

  useEffect(() => {
    setVisibleLimit(INITIAL_VISIBLE_LIMIT);
  }, [query, filter]);

  const isFast = slot === 'fast';

  // Sort list slightly differently for the Fast slot so fast-recommended models surface first.
  const orderedModels = useMemo(() => {
    if (!isFast) return models;
    return [...models].sort((a, b) => {
      const aFastRec = Number(Boolean(a.fastRecommended));
      const bFastRec = Number(Boolean(b.fastRecommended));
      if (aFastRec !== bFastRec) return bFastRec - aFastRec;
      const aFastTier = Number(a.tier === 'fast');
      const bFastTier = Number(b.tier === 'fast');
      if (aFastTier !== bFastTier) return bFastTier - aFastTier;
      return Number(Boolean(b.recommended)) - Number(Boolean(a.recommended));
    });
  }, [models, isFast]);

  const selectedMeta = useMemo<ModelOption>(() => {
    const found = orderedModels.find(item => item.id === value);
    if (found) return found;
    if (!value.trim()) {
      return { id: '', name: '尚未选择模型', description: '请从下方列表挑选一款模型' };
    }
    return {
      id: value,
      name: prettifyModelName(value),
      description: '当前已选模型',
      tier: inferModelTier(value),
      vendor: inferModelVendor(value, provider),
    };
  }, [orderedModels, value, provider]);

  // Discover top vendors when the catalog aggregates multiple labs (e.g. OpenRouter, SiliconFlow).
  const topVendors = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of orderedModels) {
      const vendor = item.vendor || inferModelVendor(item.id, provider);
      if (vendor) counts.set(vendor, (counts.get(vendor) || 0) + 1);
    }
    if (counts.size < 3) return [];
    const priority = ['Anthropic', 'OpenAI', 'Google', 'DeepSeek', 'Qwen', 'Moonshot', 'Zhipu', 'xAI', 'Meta'];
    return [...counts.entries()]
      .sort((a, b) => {
        const pa = priority.indexOf(a[0]);
        const pb = priority.indexOf(b[0]);
        if (pa !== -1 || pb !== -1) {
          return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb);
        }
        return b[1] - a[1];
      })
      .slice(0, 6)
      .map(([vendor]) => vendor);
  }, [orderedModels, provider]);

  const hasRecommended = useMemo(
    () => orderedModels.some(item => (isFast ? Boolean(item.fastRecommended || item.tier === 'fast') : Boolean(item.recommended))),
    [orderedModels, isFast],
  );

  const availableTiers = useMemo(() => {
    const set = new Set<ModelTier>();
    for (const item of orderedModels) {
      if (item.tier) set.add(item.tier);
    }
    return (['flagship', 'fast', 'reasoning', 'balanced'] as ModelTier[]).filter(t => set.has(t));
  }, [orderedModels]);

  const trimmedQuery = query.trim();

  const filteredModels = useMemo(() => {
    const q = trimmedQuery.toLowerCase();
    return orderedModels.filter(item => {
      if (filter === 'recommended') {
        const ok = isFast ? Boolean(item.fastRecommended || item.tier === 'fast') : Boolean(item.recommended);
        if (!ok) return false;
      } else if (filter.startsWith('vendor:')) {
        const targetVendor = filter.slice('vendor:'.length);
        const itemVendor = item.vendor || inferModelVendor(item.id, provider);
        if (itemVendor !== targetVendor) return false;
      } else if (filter !== 'all') {
        if (item.tier !== filter) return false;
      }
      if (!q) return true;
      const haystack = `${item.name} ${item.id} ${item.description} ${item.vendor || ''} ${item.tier ? TIER_LABELS[item.tier] : ''}`.toLowerCase();
      return q.split(/\s+/).every(token => haystack.includes(token));
    });
  }, [orderedModels, filter, trimmedQuery, isFast, provider]);

  const exactMatch = useMemo(
    () => Boolean(trimmedQuery && orderedModels.some(item => item.id.toLowerCase() === trimmedQuery.toLowerCase())),
    [orderedModels, trimmedQuery],
  );

  const canUseCustomQuery = Boolean(trimmedQuery && /^[a-zA-Z0-9._:/@-]{2,160}$/.test(trimmedQuery) && !exactMatch);
  const shownModels = filteredModels.slice(0, visibleLimit);
  const remainingCount = Math.max(0, filteredModels.length - shownModels.length);
  const showSearchAndFilters = orderedModels.length > 5 || provider === 'custom';

  return (
    <div className="model-picker">
      <div className="model-picker-heading">
        <div>
          <h3>{isFast ? '轻量 / 顾问模型' : '主规划模型'}</h3>
          <p>
            {loading ? (
              <span className="model-picker-loading-inline">
                <LoaderCircle size={13} className="spin" /> 正在同步可用模型列表…
              </span>
            ) : (
              statusText
            )}
          </p>
        </div>
        <button
          type="button"
          className="text-button model-refresh-btn"
          disabled={loading || !canRefresh}
          onClick={onRefresh}
        >
          <RefreshCw size={13} className={loading ? 'spin' : ''} />
          {source === 'live' ? '重新同步' : '同步账户模型'}
        </button>
      </div>

      {/* Current selected summary */}
      <div className="model-selected-summary" aria-live="polite">
        <div className="model-selected-main">
          <span className="model-selected-label">当前已选</span>
          <strong>{selectedMeta.name}</strong>
          {selectedMeta.tier && (
            <span className={`model-tier-tag tier-${selectedMeta.tier}`}>
              {TIER_LABELS[selectedMeta.tier]}
            </span>
          )}
          {selectedMeta.contextLength && (
            <span className="model-ctx-tag">{formatContextLength(selectedMeta.contextLength)}</span>
          )}
        </div>
        <div className="model-selected-meta">
          <span>{selectedMeta.description}</span>
          {selectedMeta.id && <code className="model-id-caption">{selectedMeta.id}</code>}
        </div>
      </div>

      {/* Search & filter controls */}
      {showSearchAndFilters && (
        <div className="model-picker-controls">
          <div className="model-search-box">
            <Search size={15} className="model-search-icon" aria-hidden="true" />
            <input
              type="text"
              value={query}
              spellCheck={false}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && canUseCustomQuery) {
                  e.preventDefault();
                  onChange(trimmedQuery);
                  setQuery('');
                }
              }}
              placeholder={
                orderedModels.length > 0
                  ? `在 ${orderedModels.length} 款模型中搜索（如 Claude、Gemini、Qwen、Flash…）`
                  : '先填写接口地址并点击「同步账户模型」，或直接输入模型 ID 回车'
              }
              aria-label={isFast ? '搜索轻量模型' : '搜索主规划模型'}
            />
            {query && (
              <button
                type="button"
                className="model-search-clear"
                aria-label="清空搜索"
                onClick={() => setQuery('')}
              >
                <X size={14} />
              </button>
            )}
          </div>

          {orderedModels.length > 6 && (
            <div className="model-filter-bar" role="group" aria-label="按类别或厂商筛选模型">
              <button
                type="button"
                className={`model-filter-chip ${filter === 'all' ? 'is-active' : ''}`}
                onClick={() => setFilter('all')}
              >
                全部 ({orderedModels.length})
              </button>
              {hasRecommended && (
                <button
                  type="button"
                  className={`model-filter-chip ${filter === 'recommended' ? 'is-active' : ''}`}
                  onClick={() => setFilter('recommended')}
                >
                  <Sparkles size={11} /> 推荐
                </button>
              )}
              {availableTiers.map(tier => (
                <button
                  type="button"
                  key={tier}
                  className={`model-filter-chip ${filter === tier ? 'is-active' : ''}`}
                  onClick={() => setFilter(tier)}
                >
                  {TIER_LABELS[tier]}
                </button>
              ))}
              {topVendors.length > 0 && <span className="model-filter-divider" aria-hidden="true" />}
              {topVendors.map(vendor => (
                <button
                  type="button"
                  key={vendor}
                  className={`model-filter-chip ${filter === `vendor:${vendor}` ? 'is-active' : ''}`}
                  onClick={() => setFilter(`vendor:${vendor}`)}
                >
                  {vendor}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Scrollable full model catalog (zero hard truncation) */}
      <div className="model-catalog-list" role="listbox" aria-label={isFast ? '可选轻量模型列表' : '可选主规划模型列表'}>
        {shownModels.map(item => {
          const selected = value === item.id;
          const showRec = isFast ? Boolean(item.fastRecommended) : Boolean(item.recommended);
          const ctxLabel = formatContextLength(item.contextLength);
          return (
            <button
              type="button"
              role="option"
              aria-selected={selected}
              key={item.id}
              className={`model-catalog-row ${selected ? 'is-selected' : ''}`}
              onClick={() => onChange(item.id)}
            >
              <span className="model-row-check" aria-hidden="true">
                {selected ? <Check size={14} /> : <i />}
              </span>
              <span className="model-row-body">
                <span className="model-row-title-line">
                  <strong>{item.name}</strong>
                  {showRec && <em className="model-rec-badge">{isFast ? '轻量推荐' : '推荐'}</em>}
                  {item.tier && (
                    <span className={`model-tier-tag tier-${item.tier}`}>
                      {TIER_LABELS[item.tier]}
                    </span>
                  )}
                  {ctxLabel && <span className="model-ctx-tag">{ctxLabel}</span>}
                </span>
                <span className="model-row-desc-line">
                  <span className="model-row-desc">{item.description}</span>
                  <code className="model-row-id">{item.id}</code>
                </span>
              </span>
            </button>
          );
        })}

        {remainingCount > 0 && (
          <button
            type="button"
            className="model-load-more"
            onClick={() => setVisibleLimit(prev => prev + VISIBLE_STEP)}
          >
            展开更多模型（还有 {remainingCount} 款，也可直接在上方搜索）
          </button>
        )}

        {shownModels.length === 0 && !canUseCustomQuery && (
          <div className="model-catalog-empty">
            {orderedModels.length === 0
              ? '填写上方接口地址并点击「同步账户模型」即可自动列出可用模型；也可直接在搜索框输入模型 ID 回车选用。'
              : '未找到匹配的模型，试试换个关键词，或直接输入完整模型 ID 回车选用。'}
          </div>
        )}

        {canUseCustomQuery && (
          <button
            type="button"
            className="model-custom-use-row"
            onClick={() => {
              onChange(trimmedQuery);
              setQuery('');
            }}
          >
            <span>直接使用自定义模型 ID：<strong>{trimmedQuery}</strong></span>
            <em>点击选用</em>
          </button>
        )}
      </div>
    </div>
  );
}
