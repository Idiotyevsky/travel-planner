import { usePhotoKeys } from './usePhotoKeys';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Columns2, Heart, MessageCircle, RefreshCw, Search, Sun, Train, Wallet } from 'lucide-react';
import { lookupCity } from '../../core/counsel-research';
import { ResearchSession } from '../../core/research';
import type { Settings, TripDraft } from '../../core/types';
import type { DestinationProposal } from '../../core/traveler-memory';
import { findFootprintEntry, type FootprintsStore } from '../../core/travel-footprints';
import { openExternal } from '../../platform/bridge';
import { photo, sceneFor } from './Scenes';

function References({ city, settings, draft }: { city: string; settings: Settings; draft: TripDraft }) {
  const [links, setLinks] = useState<{ title: string; url: string; excerpt?: string }[]>([]);
  const [status, setStatus] = useState('');
  const [origin, setOrigin] = useState(draft.origin);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function lookup(topic: string) {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    setStatus('查询中…');
    setLinks([]);
    const research = new ResearchSession(settings, c.signal, () => {});
    try {
      if (topic === '驾车' || topic === '近期预报') {
        const summary = await lookupCity(city, origin.trim(), topic, c.signal);
        if (!c.signal.aborted) setStatus(summary);
        return;
      }
      const query = [
        topic === '交通' ? origin : '',
        city,
        draft.startDate,
        topic === '交通' ? '高铁 交通 时长 票价' : topic === '天气' ? '天气预报 气温' : '旅行 人均费用 住宿 餐饮',
      ]
        .filter(Boolean)
        .join(' ');
      await research.execute('web_search', {
        query: query.slice(0, 128),
        topic: topic === '交通' ? 'transport' : 'general',
      });
      if (c.signal.aborted) return;
      setLinks(research.sources.slice(0, 3));
      setStatus(research.sources.length ? topic : '暂未找到相关资料，请稍后重试。');
    } catch {
      if (!c.signal.aborted) setStatus('查询失败，请检查搜索设置。');
    }
  }
  const [costs, setCosts] = useState(['', '', '']);
  const amount = costs.reduce((sum, v) => sum + Number(v), 0);
  const ceiling = draft.budget * (draft.budgetType === 'person' ? draft.travelers : 1);
  return (
    <details className="cr-references">
      <summary>查交通、花费和天气</summary>
      {settings.searchEnabled || settings.hasAmapKey ? (
        <>
          <input
            placeholder="出发地"
            aria-label="查询出发地"
            maxLength={60}
            value={origin}
            onChange={(e) => {
              controller.current?.abort();
              setLinks([]);
              setStatus('');
              setOrigin(e.target.value);
            }}
          />
          <div className="cr-row">
            {[
              ...(settings.hasAmapKey ? ['驾车', '近期预报'] : []),
              ...(settings.searchEnabled ? ['交通', '花费', '天气'] : []),
            ].map((t) => (
              <button
                key={t}
                disabled={status === '查询中…' || ((t === '交通' || t === '驾车') && !origin.trim())}
                onClick={() => void lookup(t)}
              >
                <Search />
                {t==='近期预报'?'16 天天气':t==='天气'?'搜索天气':t}
              </button>
            ))}
          </div>
          {status && <small role="status" style={{whiteSpace:'pre-line'}}>{status}</small>}
          {links.map((l) => (
            <div key={l.url}>
              <button onClick={() => void openExternal(l.url).catch(() => setStatus('链接暂时无法打开'))}>
                {l.title} ↗
              </button>
              <p>{l.excerpt?.slice(0, 160)}</p>
            </div>
          ))}
        </>
      ) : (
        <p>在设置中连接高德或开启网页搜索。</p>
      )}
      <details>
        <summary>估算全程花费</summary>
        {['往返交通', '住宿合计', '餐饮及其他'].map((label, i) => (
          <label key={label}>
            {label}
            <input
              type="number"
              min="0"
              max="10000000"
              placeholder="全员合计（元）"
              value={costs[i]}
              onChange={(e) => setCosts(costs.map((v, n) => (n === i ? e.target.value : v)))}
            />
          </label>
        ))}
        {costs.every((v) => v !== '' && Number(v) >= 0 && Number(v) <= 10000000) && (
          <p>
            预计共 ¥{amount.toFixed(2)}{' '}
            {ceiling > 0 && draft.includeTransport
              ? (amount > ceiling ? ' · 超出预算 ¥' : ' · 预算余量 ¥') + Math.abs(ceiling - amount).toFixed(2)
              : ''}
          </p>
        )}
      </details>
    </details>
  );
}

export function Ideas({
  visible,
  items,
  settings,
  draft,
  choose,
  feedback,
  askAbout,
  connected,
  saved,
  footprints,
  toggle,
  onMarkVisited,
  onSwapOne,
}: {
  visible: boolean;
  items: DestinationProposal[];
  settings: Settings;
  draft: TripDraft;
  choose: (p: DestinationProposal) => void;
  feedback: (s: string) => void;
  askAbout?: (p: DestinationProposal) => void;
  connected: boolean;
  saved: DestinationProposal[];
  footprints?: FootprintsStore;
  toggle: (p: DestinationProposal) => void;
  onMarkVisited?: (p: DestinationProposal) => void;
  onSwapOne?: (p: DestinationProposal) => void;
}) {
  const [index, setIndex] = useState(0);
  const [compare, setCompare] = useState(false);
  usePhotoKeys(visible && !compare, index, items.length, setIndex);
  const active = items[index] || items[0];
  return (
    <section className="cr-ideas">
      <div className="cr-row">
        <span>
          {connected ? '旅行提案' : '本地精选'} · {items.length} 个去处
        </span>
        {items.length > 1 && (
          <>
            <button onClick={() => setCompare(!compare)}>
              <Columns2 />
              {compare ? '单独看' : '并排比较'}
            </button>
            {!compare && (
              <>
                <button
                  aria-label="上一个去处"
                  onClick={() => setIndex((index + items.length - 1) % items.length)}
                >
                  <ChevronLeft />
                </button>
                <span aria-live="polite">{index + 1} / {items.length}</span>
                <button aria-label="下一个去处" onClick={() => setIndex((index + 1) % items.length)}>
                  <ChevronRight />
                </button>
              </>
            )}
          </>
        )}
      </div>
      <div className={compare ? 'cr-compare' : ''}>
        {items.map((item, i) => (
          <article key={item.city + i} hidden={!compare && i !== index}>
            <figure>
              <img src={photo(sceneFor(item))} alt="" />
              <figcaption>意境配图 · 非当地实景</figcaption>
            </figure>
            <section>
              <div className="cr-idea-head">
                <span className="cr-eyebrow">{connected && items.length === 3 && i === 2 ? '换种风景 · ' : ''}{item.region || '旅行提案'}</span>
                <h1>{item.city}</h1>
                <strong>{item.tagline}</strong>
              </div>

              {(item.transitHint || item.budgetHint || item.seasonFit) && (
                <dl className="cr-idea-facts">
                  {item.transitHint && (
                    <div>
                      <dt><Train size={13} /> 交通与天数</dt>
                      <dd>{item.transitHint}</dd>
                    </div>
                  )}
                  {item.budgetHint && (
                    <div>
                      <dt><Wallet size={13} /> 参考花费</dt>
                      <dd>{item.budgetHint}</dd>
                    </div>
                  )}
                  {item.seasonFit && (
                    <div>
                      <dt><Sun size={13} /> 当季体感</dt>
                      <dd>{item.seasonFit}</dd>
                    </div>
                  )}
                </dl>
              )}

              <div className="cr-idea-story">
                <p className="cr-idea-soul">{item.soulNote}</p>
                {item.daySketch && (
                  <p className="cr-idea-sketch">
                    <em>舒服的一天：</em>
                    {item.daySketch}
                  </p>
                )}
              </div>

              {!!item.highlights?.length && (
                <div className="cr-idea-highlights" aria-label="代表性去处与体验">
                  {item.highlights.map(tag => (
                    <span key={tag}>{tag}</span>
                  ))}
                </div>
              )}

              <p className="cr-caveat">大实话提醒 · {item.honestCaveat}</p>
              <References city={item.city} settings={settings} draft={draft} />
              <div className="cr-row cr-footprint-bar">
                <button className="primary" onClick={() => choose(item)}>
                  去这里 <ArrowRight />
                </button>
                {(() => {
                  const fp = footprints ? findFootprintEntry(footprints, item.city) : undefined;
                  const isWant = fp?.status === 'want' || saved.some((p) => p.city === item.city);
                  const isVisited = fp?.status === 'visited';
                  return (
                    <>
                      <button
                        className={isWant ? 'is-active-want' : ''}
                        aria-pressed={isWant}
                        onClick={() => toggle(item)}
                      >
                        <Heart size={15} />
                        {isWant ? '已想去' : '想去'}
                      </button>
                      {onMarkVisited && (
                        <button
                          className={isVisited ? 'is-active-visited' : ''}
                          aria-pressed={isVisited}
                          onClick={() => onMarkVisited(item)}
                        >
                          <Check size={15} />
                          {isVisited ? '已点亮去过' : '去过'}
                        </button>
                      )}
                      {onSwapOne && (
                        <button onClick={() => onSwapOne(item)}>
                          <RefreshCw size={14} /> 换一个
                        </button>
                      )}
                    </>
                  );
                })()}
                {connected && askAbout && (
                  <button onClick={() => askAbout(item)}>
                    <MessageCircle size={15} /> 聊聊这座城
                  </button>
                )}
              </div>
            </section>
          </article>
        ))}
      </div>
      <div className="cr-row">
        {(connected ? ['太远了', '想再安静一点', '预算有点高', '换一种风景'] : ['换一组']).map((t) => (
          <button
            key={t}
            onClick={() => feedback((compare ? '这些地方' : active.city) + '，' + t + '，请换一组推荐。')}
          >
            {t}
          </button>
        ))}
      </div>
    </section>
  );
}
