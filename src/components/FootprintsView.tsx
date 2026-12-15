import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Compass,
  Globe2,
  Heart,
  MapPin,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  searchPlaces,
  PROVINCE_ORDER,
} from '../data/china-cities';
import {
  FOOTPRINT_POLICY_META,
  commitBatchFootprints,
  dismissCompletedTripPrompt,
  footprintStats,
  loadFootprints,
  parseBatchFootprintInput,
  provinceQuickCities,
  removeFootprint,
  saveFootprints,
  setFootprintPolicy,
  toggleProvinceCityVisited,
  unlitCompletedTrips,
  upsertFootprint,
  type FootprintEntry,
  type FootprintPolicy,
  type FootprintStatus,
  type FootprintsStore,
  type ParsedBatchItem,
} from '../core/travel-footprints';
import type { SavedTrip } from '../core/types';
import ChinaFootprintMap from './ChinaFootprintMap';
import DetailDrawer from './DetailDrawer';

export default function FootprintsView({
  trips,
  onNotify,
  onCountChange,
}: {
  trips: SavedTrip[];
  onNotify?: (message: string) => void;
  onCountChange?: (cityCount: number) => void;
}) {
  const [store, setStore] = useState<FootprintsStore>(loadFootprints);
  const [listTab, setListTab] = useState<'visited' | 'want'>('visited');
  const [selectedProvince, setSelectedProvince] = useState<string | null>(null);
  const [recentlyLitName, setRecentlyLitName] = useState<string | null>(null);
  const [cityFilter, setCityFilter] = useState('');

  // Drawers
  const [editingEntry, setEditingEntry] = useState<FootprintEntry | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);

  const stats = useMemo(() => footprintStats(store), [store]);
  const completedPrompts = useMemo(() => unlitCompletedTrips(trips, store), [trips, store]);

  function commit(next: FootprintsStore, litName?: string) {
    const saved = saveFootprints(next);
    setStore(saved);
    onCountChange?.(footprintStats(saved).cityCount);
    if (litName) {
      setRecentlyLitName(litName);
      window.setTimeout(() => {
        setRecentlyLitName((cur) => (cur === litName ? null : cur));
      }, 1500);
    }
  }

  function handleQuickToggle(cityName: string, province: string) {
    const res = toggleProvinceCityVisited(store, cityName, province);
    commit(res.store, res.visited ? cityName : undefined);
  }

  function handlePolicyChange(policy: FootprintPolicy) {
    commit(setFootprintPolicy(store, policy));
  }

  const quickCities = useMemo(
    () => (selectedProvince ? provinceQuickCities(selectedProvince, store) : []),
    [selectedProvince, store],
  );

  const visibleCities = useMemo(() => {
    const q = cityFilter.trim();
    if (!q || !selectedProvince) return quickCities;
    const hits = new Set(searchPlaces(q, selectedProvince).map(c => c.name));
    return quickCities.filter(c => hits.has(c.name) || c.name.includes(q));
  }, [quickCities, cityFilter, selectedProvince]);

  const activeGroups = listTab === 'visited' ? stats.visitedByProvince : stats.wantByProvince;
  const avoidEntries = useMemo(
    () => store.entries.filter((e) => e.status === 'avoid'),
    [store.entries],
  );

  return (
    <div className="fp-page">
      {/* Editorial Masthead & Counters */}
      <header className="fp-hero">
        <div className="fp-hero-left">
          <p className="fp-hero-poem">走过的地方，都是生活的一部分。</p>
          <dl className="fp-counters" aria-label="足迹统计">
            <div>
              <dt>省级地区</dt>
              <dd>{stats.provinceCount}</dd>
            </div>
            <div>
              <dt>座城市</dt>
              <dd>{stats.cityCount}</dd>
            </div>
            <div>
              <dt>处地点</dt>
              <dd>{stats.spotCount}</dd>
            </div>
            {stats.overseasCount > 0 && (
              <div>
                <dt>海外城市</dt>
                <dd>{stats.overseasCount}</dd>
              </div>
            )}
          </dl>
        </div>

        <div className="fp-hero-actions">
          <button type="button" className="secondary" onClick={() => setBatchOpen(true)}>
            <Upload size={15} /> 批量录入
          </button>
          <button type="button" className="primary" onClick={() => setAddOpen(true)}>
            <Plus size={15} /> 添加足迹
          </button>
        </div>
      </header>

      {/* Gentle prompt for completed trips */}
      {completedPrompts.length > 0 && (
        <section className="fp-past-prompt" aria-label="已结束行程点亮提醒">
          <Sparkles size={15} />
          <span>
            之前规划的「<strong>{completedPrompts[0].destination}</strong>」已结束，这次成行了吗？
          </span>
          <div className="fp-past-prompt-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                const target = completedPrompts[0];
                const res = upsertFootprint(store, {
                  name: target.destination,
                  province: target.province,
                  status: 'visited',
                  visitTime: target.endDate.slice(0, 7).replace('-', '年') + '月',
                });
                commit(res.store, res.entry.name);
                onNotify?.(`已点亮 ${res.entry.name}`);
              }}
            >
              <Check size={14} /> 点亮{completedPrompts[0].destination}
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => commit(dismissCompletedTripPrompt(store, completedPrompts[0].tripId))}
            >
              没去
            </button>
          </div>
        </section>
      )}

      {/* 7:3 Split Stage: Atlas Map + Interactive Directory */}
      <section className="fp-stage">
        <div className="fp-stage-map">
          <ChinaFootprintMap
            entries={store.entries}
            mode={listTab}
            selectedProvince={selectedProvince}
            recentlyLitName={recentlyLitName}
            onSelectProvince={(prov) => {
              setSelectedProvince(prov);
              setCityFilter('');
            }}
            onSelectCity={(entry) => setEditingEntry(entry)}
            onQuickToggleCity={handleQuickToggle}
          />
        </div>

        <aside className="fp-panel" aria-label="足迹清单与点选">
          {selectedProvince ? (
            <div className="fp-province-picker">
              <div className="fp-picker-head">
                <button
                  type="button"
                  className="text-button fp-back-link"
                  onClick={() => setSelectedProvince(null)}
                >
                  <ArrowLeft size={14} /> 返回全部
                </button>
                <div className="fp-picker-title-row">
                  <h3>{selectedProvince}</h3>
                  <span>
                    已点亮 {quickCities.filter(c => c.entry?.status === 'visited').length} / {quickCities.length}
                  </span>
                </div>
              </div>

              <input type="search" className="fp-city-filter" aria-label="筛选本省地点"
                placeholder={`搜索${selectedProvince}的城市`}
                value={cityFilter} onChange={e => setCityFilter(e.target.value)} />
              <div className="fp-city-check-grid" key={selectedProvince}>
                {!visibleCities.length && <small style={{ gridColumn: '1 / -1' }}>未找到，可通过“添加足迹”手动记录。</small>}
                {visibleCities.map((city) => {
                  const visited = city.entry?.status === 'visited';
                  const isWant = city.entry?.status === 'want';
                  return (
                    <div
                      key={city.name}
                      className={`fp-city-tile ${visited ? 'is-visited' : isWant ? 'is-want' : ''}`}
                    >
                      <button
                        type="button"
                        className="fp-city-tile-main"
                        aria-pressed={visited}
                        onClick={() => handleQuickToggle(city.name, selectedProvince)}
                      >
                        <span className="fp-check-box" aria-hidden="true">
                          {visited ? <Check size={11} /> : isWant ? <Heart size={10} /> : null}
                        </span>
                        <span className="fp-city-tile-name">{city.name}</span>
                      </button>
                      {city.entry && (
                        <button
                          type="button"
                          className="fp-city-tile-edit"
                          title={`编辑 ${city.name} 详情`}
                          onClick={() => setEditingEntry(city.entry!)}
                        >
                          记录
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

            </div>
          ) : (
            <div className="fp-directory">
              <div className="fp-panel-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={listTab === 'visited'}
                  className={listTab === 'visited' ? 'is-active' : ''}
                  onClick={() => setListTab('visited')}
                >
                  去过 <span>{stats.cityCount}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={listTab === 'want'}
                  className={listTab === 'want' ? 'is-active' : ''}
                  onClick={() => setListTab('want')}
                >
                  想去 <span>{stats.wantCount}</span>
                </button>
              </div>

              {activeGroups.length === 0 ? (
                <div className="fp-panel-empty">
                  <MapPin size={22} />
                  {listTab === 'visited' ? (
                    <>
                      <p>点击左侧省份点亮去过的城市，或一次批量导入。</p>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setBatchOpen(true)}
                      >
                        批量录入去过的城市
                      </button>
                    </>
                  ) : (
                    <>
                      <p>在心旅室看到心动的去处，点击「想去」会自动收进这里。</p>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setAddOpen(true)}
                      >
                        添加想去的城市
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <div className="fp-group-list">
                  {activeGroups.map((group) => (
                    <section key={group.province} className="fp-group">
                      <div className="fp-group-head">
                        {group.province === '海外' ? (
                          <span className="fp-group-name is-overseas">
                            <Globe2 size={13} /> 海外
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="fp-group-name"
                            onClick={() => { setCityFilter(''); setSelectedProvince(group.province); }}
                          >
                            {group.province}
                          </button>
                        )}
                        <span className="fp-group-count">{group.entries.length}</span>
                      </div>
                      <div className="fp-chip-row">
                        {group.entries.map((entry) => (
                          <button
                            key={entry.id}
                            type="button"
                            className={`fp-city-chip ${entry.revisit ? 'is-revisit' : ''}`}
                            onClick={() => setEditingEntry(entry)}
                          >
                            <span>{entry.name}</span>
                            {entry.spots.length > 0 && (
                              <small>{entry.spots.length}</small>
                            )}
                          </button>
                        ))}
                      </div>
                    </section>
                  ))}
                </div>
              )}

              {avoidEntries.length > 0 && (
                <details className="fp-avoid-fold">
                  <summary>暂不考虑 · {avoidEntries.length}</summary>
                  <div className="fp-chip-row">
                    {avoidEntries.map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        className="fp-city-chip is-avoid"
                        onClick={() => setEditingEntry(entry)}
                      >
                        {entry.name}
                      </button>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}
        </aside>
      </section>

      {/* Quiet Recommendation Policy Strip */}
      <footer className="fp-policy-bar" aria-label="智能推荐策略">
        <div className="fp-policy-label">
          <Compass size={15} />
          <div>
            <strong>心旅室推荐策略</strong>
            <span>{FOOTPRINT_POLICY_META[store.policy].desc}</span>
          </div>
        </div>
        <div className="fp-policy-switch" role="radiogroup" aria-label="选择推荐策略">
          {(['explore', 'balanced', 'revisit'] as FootprintPolicy[]).map((key) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={store.policy === key}
              className={store.policy === key ? 'is-active' : ''}
              onClick={() => handlePolicyChange(key)}
            >
              {FOOTPRINT_POLICY_META[key].label}
            </button>
          ))}
        </div>
      </footer>

      {/* City Detail Drawer */}
      {editingEntry && (
        <CityDetailDrawer
          entry={editingEntry}
          onClose={() => setEditingEntry(null)}
          onSave={(updated) => {
            const res = upsertFootprint(store, {
              id: editingEntry.id,
              name: updated.name,
              province: updated.province,
              country: updated.country,
              status: updated.status,
              revisit: updated.revisit,
              visitTime: updated.visitTime,
              visitCount: updated.visitCount,
              spots: updated.spots,
              replaceSpots: true,
              note: updated.note,
            });
            commit(res.store, updated.status === 'visited' ? res.entry.name : undefined);
            setEditingEntry(null);
            onNotify?.(`已更新 ${res.entry.name}`);
          }}
          onDelete={() => {
            commit(removeFootprint(store, editingEntry.id));
            setEditingEntry(null);
            onNotify?.(`已移除 ${editingEntry.name}`);
          }}
        />
      )}

      {/* Batch Input Drawer */}
      {batchOpen && (
        <BatchEntryDrawer
          store={store}
          onClose={() => setBatchOpen(false)}
          onCommit={(items, status) => {
            const res = commitBatchFootprints(store, items, status);
            commit(res.store, items[0]?.name);
            setBatchOpen(false);
            const total = res.addedCount + res.updatedCount;
            onNotify?.(
              status === 'visited'
                ? `已点亮 ${total} 座城市`
                : `已将 ${total} 座城市加入想去清单`,
            );
          }}
        />
      )}

      {/* Single Add Drawer */}
      {addOpen && (
        <QuickAddDrawer
          defaultStatus={listTab}
          defaultProvince={selectedProvince || undefined}
          onClose={() => setAddOpen(false)}
          onAdd={(input) => {
            const res = upsertFootprint(store, input);
            commit(res.store, input.status === 'visited' ? res.entry.name : undefined);
            setAddOpen(false);
            onNotify?.(
              input.status === 'visited'
                ? `已点亮 ${res.entry.name}`
                : input.status === 'want'
                  ? `已收藏「想去」${res.entry.name}`
                  : `已标记 ${res.entry.name}`,
            );
          }}
        />
      )}
    </div>
  );
}

function CityDetailDrawer({
  entry,
  onClose,
  onSave,
  onDelete,
}: {
  entry: FootprintEntry;
  onClose: () => void;
  onSave: (next: FootprintEntry) => void;
  onDelete: () => void;
}) {
  const [status, setStatus] = useState<FootprintStatus>(entry.status);
  const [revisit, setRevisit] = useState(Boolean(entry.revisit));
  const [visitTime, setVisitTime] = useState(entry.visitTime || '');
  const [visitCount, setVisitCount] = useState(entry.visitCount ? String(entry.visitCount) : '');
  const [spots, setSpots] = useState<string[]>(entry.spots);
  const [spotInput, setSpotInput] = useState('');
  const [note, setNote] = useState(entry.note || '');

  function addSpot() {
    const parts = spotInput
      .split(/[、,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!parts.length) return;
    setSpots((prev) => {
      const seen = new Set(prev.map((p) => p.toLowerCase()));
      const merged = [...prev];
      for (const p of parts) {
        if (!seen.has(p.toLowerCase())) {
          seen.add(p.toLowerCase());
          merged.push(p);
        }
      }
      return merged;
    });
    setSpotInput('');
  }

  const subtitle =
    entry.province === '海外'
      ? entry.country
        ? `海外 · ${entry.country}`
        : '海外'
      : entry.province;

  return (
    <DetailDrawer title={entry.name} subtitle={subtitle} onClose={onClose} className="fp-drawer">
      <div className="fp-form">
        <div className="fp-field">
          <label>状态</label>
          <div className="fp-status-row" role="radiogroup" aria-label="足迹状态">
            {([
              ['visited', '去过'],
              ['want', '想去'],
              ['avoid', '暂不考虑'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={status === key}
                className={status === key ? 'is-active' : ''}
                onClick={() => setStatus(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {status === 'visited' && (
          <>
            <label className="fp-toggle-line">
              <input
                type="checkbox"
                checked={revisit}
                onChange={(e) => setRevisit(e.target.checked)}
              />
              <div>
                <strong>愿意再去</strong>
                <span>选择「新鲜与熟悉」或「故地重游」时仍可推荐这里</span>
              </div>
            </label>

            <div className="fp-field-grid">
              <label className="fp-field">
                <span>到访时间（选填）</span>
                <input
                  value={visitTime}
                  onChange={(e) => setVisitTime(e.target.value)}
                  placeholder="如：2024 年夏天"
                  maxLength={36}
                />
              </label>
              <label className="fp-field">
                <span>到访次数（选填）</span>
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={visitCount}
                  onChange={(e) => setVisitCount(e.target.value)}
                  placeholder="1"
                />
              </label>
            </div>

            <div className="fp-field">
              <span>去过的地点（选填）</span>
              <div className="fp-spot-add-row">
                <input
                  value={spotInput}
                  onChange={(e) => setSpotInput(e.target.value)}
                  placeholder="如：西湖、灵隐寺、小河直街"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addSpot();
                    }
                  }}
                />
                <button type="button" className="secondary" onClick={addSpot} disabled={!spotInput.trim()}>
                  添加
                </button>
              </div>
              {spots.length > 0 && (
                <div className="fp-spot-pills">
                  {spots.map((spot) => (
                    <span key={spot} className="fp-spot-pill">
                      {spot}
                      <button
                        type="button"
                        aria-label={`移除 ${spot}`}
                        onClick={() => setSpots((prev) => prev.filter((s) => s !== spot))}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <small className="fp-field-hint">下次规划重游时，城市点菜台会自动标出你去过的地点。</small>
            </div>
          </>
        )}

        <label className="fp-field">
          <span>个人感受（选填）</span>
          <textarea
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="留一句印象，比如喜欢清晨的西湖，或是某条安静的老巷…"
            maxLength={220}
          />
        </label>

        <div className="fp-drawer-footer">
          <button type="button" className="text-button fp-delete-btn" onClick={onDelete}>
            <Trash2 size={14} /> 移除足迹
          </button>
          <button
            type="button"
            className="primary"
            onClick={() =>
              onSave({
                ...entry,
                status,
                revisit: status === 'visited' ? revisit : false,
                visitTime: visitTime.trim() || undefined,
                visitCount: visitCount ? Math.max(1, Number(visitCount)) : undefined,
                spots,
                note: note.trim() || undefined,
              })
            }
          >
            保存记录
          </button>
        </div>
      </div>
    </DetailDrawer>
  );
}

function BatchEntryDrawer({
  store,
  onClose,
  onCommit,
}: {
  store: FootprintsStore;
  onClose: () => void;
  onCommit: (items: ParsedBatchItem[], status: FootprintStatus) => void;
}) {
  const [raw, setRaw] = useState('');
  const [status, setStatus] = useState<'visited' | 'want'>('visited');
  const [excludedKeys, setExcludedKeys] = useState<Set<string>>(new Set());

  const parsed = useMemo(() => parseBatchFootprintInput(raw, store), [raw, store]);
  const selectedItems = useMemo(
    () => parsed.filter((item) => !excludedKeys.has(`${item.province}::${item.name}`)),
    [parsed, excludedKeys],
  );

  const grouped = useMemo(() => {
    const map = new Map<string, ParsedBatchItem[]>();
    for (const item of selectedItems) {
      const list = map.get(item.province) || [];
      list.push(item);
      map.set(item.province, list);
    }
    return [...map.entries()];
  }, [selectedItems]);

  return (
    <DetailDrawer
      title="批量录入足迹"
      subtitle="粘贴去过或想去的城市，自动识别并归类省份"
      onClose={onClose}
      className="fp-drawer"
    >
      <div className="fp-form">
        <div className="fp-status-row" role="radiogroup" aria-label="导入类型">
          <button
            type="button"
            role="radio"
            aria-checked={status === 'visited'}
            className={status === 'visited' ? 'is-active' : ''}
            onClick={() => setStatus('visited')}
          >
            点亮为「去过」
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={status === 'want'}
            className={status === 'want' ? 'is-active' : ''}
            onClick={() => setStatus('want')}
          >
            加入「想去」
          </button>
        </div>

        <label className="fp-field">
          <span>城市列表（顿号、逗号、空格或换行分隔均可）</span>
          <textarea
            rows={4}
            autoFocus
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              setExcludedKeys(new Set());
            }}
            placeholder="例如：南京、上海、杭州、苏州、成都、重庆、大理、沙溪、厦门、泉州、京都"
          />
        </label>

        {parsed.length > 0 && (
          <div className="fp-batch-preview">
            <div className="fp-batch-preview-head">
              <strong>已识别 {selectedItems.length} 座城市</strong>
              <span>点击标签可移出本次导入</span>
            </div>
            <div className="fp-batch-groups">
              {grouped.map(([prov, items]) => (
                <div key={prov} className="fp-batch-group">
                  <span className="fp-batch-prov">{prov}</span>
                  <div className="fp-chip-row">
                    {items.map((item) => {
                      const key = `${item.province}::${item.name}`;
                      return (
                        <button
                          key={key}
                          type="button"
                          className={`fp-batch-chip ${item.alreadyVisited ? 'is-existing' : ''} ${!item.recognized ? 'is-custom' : ''}`}
                          onClick={() =>
                            setExcludedKeys((prev) => new Set([...prev, key]))
                          }
                        >
                          {item.name}
                          {item.spots.length > 0 && <small>· {item.spots[0]}</small>}
                          {item.alreadyVisited && status === 'visited' && <small>已有</small>}
                          <X size={11} />
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="fp-drawer-footer">
          <button type="button" className="text-button" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={selectedItems.length === 0}
            onClick={() => onCommit(selectedItems, status)}
          >
            {status === 'visited'
              ? `确认点亮 ${selectedItems.length} 座城市`
              : `加入 ${selectedItems.length} 座想去`}
          </button>
        </div>
      </div>
    </DetailDrawer>
  );
}

function QuickAddDrawer({
  defaultStatus,
  defaultProvince,
  onClose,
  onAdd,
}: {
  defaultStatus: 'visited' | 'want';
  defaultProvince?: string;
  onClose: () => void;
  onAdd: (input: {
    name: string;
    province?: string;
    country?: string;
    status: FootprintStatus;
    visitTime?: string;
    spots?: string[];
    note?: string;
  }) => void;
}) {
  const [query, setQuery] = useState('');
  const [province, setProvince] = useState(defaultProvince || '');
  const [country, setCountry] = useState('');
  const [status, setStatus] = useState<FootprintStatus>(defaultStatus);
  const [visitTime, setVisitTime] = useState('');
  const [spotsRaw, setSpotsRaw] = useState('');
  const [note, setNote] = useState('');

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return searchPlaces(q).slice(0, 8);
  }, [query]);

  return (
    <DetailDrawer
      title="添加足迹"
      subtitle="支持国内城市、区县古镇与海外目的地"
      onClose={onClose}
      className="fp-drawer"
    >
      <form
        className="fp-form"
        onSubmit={(e) => {
          e.preventDefault();
          const name = query.trim();
          if (!name) return;
          const spots = spotsRaw
            .split(/[、,，]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          onAdd({
            name,
            province: province || undefined,
            country: province === '海外' ? country.trim() || undefined : undefined,
            status,
            visitTime: visitTime.trim() || undefined,
            spots,
            note: note.trim() || undefined,
          });
        }}
      >
        <div className="fp-field">
          <span>城市或地点</span>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入城市、古镇或海外目的地，如 泉州、沙溪、京都"
            maxLength={32}
          />
          {matches.length > 0 && (
            <div className="fp-suggest-row">
              {matches.map((place) => (
                <button
                  key={`${place.province}-${place.name}`}
                  type="button"
                  className="fp-suggest-chip"
                  onClick={() => {
                    setQuery(place.name);
                    setProvince(place.province);
                    setCountry(place.country || '');
                  }}
                >
                  {place.name}
                  <small>{place.country || place.province}</small>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="fp-field-grid">
          <label className="fp-field">
            <span>所属省区（自动识别，可手选）</span>
            <select value={province} onChange={(e) => setProvince(e.target.value)}>
              <option value="">自动识别</option>
              {PROVINCE_ORDER.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
              <option value="海外">海外</option>
            </select>
          </label>

          {province === '海外' ? (
            <label className="fp-field">
              <span>国家或地区（选填）</span>
              <input
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                placeholder="如：日本、意大利"
                maxLength={24}
              />
            </label>
          ) : (
            <label className="fp-field">
              <span>到访时间（选填）</span>
              <input
                value={visitTime}
                onChange={(e) => setVisitTime(e.target.value)}
                placeholder="如：2024 年秋天"
                maxLength={30}
              />
            </label>
          )}
        </div>

        <div className="fp-field">
          <span>状态</span>
          <div className="fp-status-row" role="radiogroup">
            {([
              ['visited', '去过'],
              ['want', '想去'],
              ['avoid', '暂不考虑'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={status === key}
                className={status === key ? 'is-active' : ''}
                onClick={() => setStatus(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {status === 'visited' && (
          <label className="fp-field">
            <span>去过的地点（选填，顿号分隔）</span>
            <input
              value={spotsRaw}
              onChange={(e) => setSpotsRaw(e.target.value)}
              placeholder="如：西街、开元寺、清源山"
            />
          </label>
        )}

        <label className="fp-field">
          <span>个人感受（选填）</span>
          <textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="记下一句当时的感觉…"
            maxLength={200}
          />
        </label>

        <div className="fp-drawer-footer">
          <button type="button" className="text-button" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary" disabled={!query.trim()}>
            确认添加
          </button>
        </div>
      </form>
    </DetailDrawer>
  );
}
