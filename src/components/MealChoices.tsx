import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ExternalLink, MapPin, RefreshCw, Star, Utensils } from 'lucide-react';
import { canChooseMeal, diningKey, mealChoices } from '../core/dining';
import type { Dining, SavedTrip } from '../core/types';
import { desktop, openExternal } from '../platform/bridge';
import './meal-choices.css';
import { DianpingLookup } from './Dianping';

export type MealAction = (
  date: string,
  index: number,
  signal: AbortSignal,
  choice?: { data: Dining; id: string },
) => Promise<void>;

function formatDistance(meters: number) {
  return meters < 1000 ? `约 ${meters} 米` : `约 ${(meters / 1000).toFixed(1)} 公里`;
}

export default function MealChoices({
  trip,
  date,
  index,
  act,
}: {
  trip: SavedTrip;
  date: string;
  index: number;
  act: MealAction;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  const item = trip.plan.days.find((d) => d.date === date)?.items[index];
  if (!item || !canChooseMeal(item)) return null;

  const data = mealChoices(trip, date, item);
  const outdated = !data && !!trip.dining?.[diningKey(date,item)];
  const best = data?.options.find((o) => o.place.id === data.selectedId) || data?.options[0];
  const bestPrice = best?.review?.price || best?.price;

  const request = async (id?: string) => {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setError('');
    setBusy(id ? '正在更新行程与预算…' : '正在寻找附近口碑好店…');
    try {
      await act(date, index, abort.signal, id && data ? { data, id } : undefined);
      setOpen(!id);
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '查询失败，请重试');
    } finally {
      controller.current = undefined;
      setBusy('');
    }
  };

  const visit = (url: string) =>
    void openExternal(url).catch(() => setError('暂时无法打开，请检查默认浏览器。'));

  return (
    <div className={`meal-picks ${best ? 'has-inline-pick' : ''}`}>
      {best ? (
        <div className="meal-inline-card">
          <div className="meal-inline-top">
            <div className="meal-inline-title">
              <span className={`meal-badge ${data?.selectedId ? 'is-selected' : 'is-pick'}`}>
                {data?.selectedId ? '已选' : '推荐'}
              </span>
              {!item.title.includes(best.place.name) && <strong>{best.place.name}</strong>}
              {best.localFood && (
                <span className="meal-local-pill" title={`线索来源：${best.localFood.source}`}>
                  {best.localFood.name}
                </span>
              )}
            </div>
            {bestPrice ? (
              <span className="meal-price">
                ¥{bestPrice}<small>/人</small>
              </span>
            ) : null}
          </div>

          <div className="meal-inline-meta">
            {(best.review?.rating || best.rating) ? (
              <span className="meal-rating">
                <Star size={11} /> {best.review?.rating || best.rating}
              </span>
            ) : null}
            {best.cuisine && !/^餐饮服务$/.test(best.cuisine) && <span>{best.cuisine}</span>}
            <span>{formatDistance(best.meters)}</span>
            {(best.review?.hours || best.hours) && <span>营业 {best.review?.hours || best.hours}</span>}
          </div>

          {best.reason && best.reason !== item.description && (
            <p className="meal-inline-reason">{best.reason}</p>
          )}

          <div className="meal-inline-actions">
            <button
              type="button"
              className="meal-inline-toggle"
              aria-expanded={open}
              disabled={!!busy}
              onClick={() => (data ? setOpen(!open) : void request())}
            >
              <Utensils size={12} />
              <span>{busy || (open ? '收起备选' : '换一家')}</span>
              {!busy && <ChevronDown size={13} className={open ? 'is-rotated' : ''} />}
            </button>
            <button
              type="button"
              className="meal-inline-nav"
              onClick={() =>
                visit(
                  'https://uri.amap.com/marker?position=' +
                    best.place.longitude +
                    ',' +
                    best.place.latitude +
                    '&name=' +
                    encodeURIComponent(best.place.name),
                )
              }
            >
              <MapPin size={12} /> 导航
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="meal-head"
          aria-expanded={open}
          disabled={!!busy}
          onClick={() => (data ? setOpen(!open) : void request())}
        >
          <Utensils size={13} />
          <span>{busy || (outdated ? '原推荐位置不符，重新查找餐厅' : '查找附近口碑餐厅')}</span>
          {!busy && <ChevronDown size={13} />}
        </button>
      )}

      {error && <p className="meal-error" role="alert">{error}</p>}

      {data && open && (
        <div className="meal-menu">
          <div className="meal-menu-bar">
            <span className="meal-caption">
              {data.anchor} 附近精选{data.reviewNote ? ` · ${data.reviewNote}` : ''}
            </span>
            <button
              type="button"
              className="meal-refresh"
              disabled={!!busy}
              onClick={() => void request()}
            >
              <RefreshCw size={12} /> 换一批
            </button>
          </div>

          <div className="meal-list">
            {data.options.slice(0, 3).map((option, rank) => {
              const { place, meters, rating, price, hours, cuisine, tags, review, reason, deal } = option;
              const selected = data.selectedId === place.id;
              const displayPrice = review?.price || price;
              const displayRating = review?.rating || rating;
              const dishes = (review?.dishes?.length ? review.dishes : tags || []).slice(0, 4);
              const highlights = (review?.highlights || []).slice(0, 3);
              const displayHours = review?.hours || hours;

              return (
                <article
                  className={`meal-place ${selected ? 'is-selected' : ''} ${rank === 0 && !data.selectedId ? 'is-featured' : ''}`}
                  key={place.id}
                >
                  <div className="meal-place-top">
                    <div className="meal-place-title">
                      {selected ? (
                        <span className="meal-badge is-selected">已选</span>
                      ) : rank === 0 ? (
                        <span className="meal-badge is-pick">首选</span>
                      ) : null}
                      <strong>{place.name}</strong>
                    </div>
                    {displayPrice ? (
                      <span className="meal-price">¥{displayPrice}<small>/人</small></span>
                    ) : null}
                  </div>

                  <div className="meal-meta">
                    {displayRating ? (
                      <span className="meal-rating">
                        <Star size={12} /> {displayRating}
                        {review?.reviews ? ` (${review.reviews}条)` : ''}
                      </span>
                    ) : null}
                    {cuisine && !/^餐饮服务$/.test(cuisine) && <span>{cuisine}</span>}
                    {option.localFood && (
                      <span className="meal-local-pill" title={`线索来源：${option.localFood.source}`}>
                        在地风味 · {option.localFood.name}
                      </span>
                    )}
                    <span>{formatDistance(meters)}</span>
                    {displayHours && <span>营业 {displayHours}</span>}
                  </div>

                  {option.publicMenu && (() => {
                    const extras = [
                      !displayPrice && option.publicMenu.price ? `人均约 ¥${option.publicMenu.price}` : '',
                      !displayHours && option.publicMenu.hours ? `营业 ${option.publicMenu.hours}` : '',
                      ...option.publicMenu.dishes.filter(d => !dishes.includes(d)),
                    ].filter(Boolean);
                    if (!extras.length) return null;
                    return (
                      <div className="meal-web-ref">
                        <span>补充风味：{extras.join(' · ')}</span>
                        <button
                          type="button"
                          className="meal-web-ref-link"
                          onClick={() => visit(option.publicMenu!.url)}
                        >
                          查看来源 <ExternalLink size={11} />
                        </button>
                      </div>
                    );
                  })()}
                  {reason && <p className="meal-reason">{reason}</p>}

                  {(dishes.length > 0 || highlights.length > 0) && (
                    <div className="meal-tags">
                      {dishes.map((dish) => (
                        <span className="meal-dish-pill" key={dish}>
                          {dish}
                        </span>
                      ))}
                      {highlights.map((tag) => (
                        <span className="meal-highlight-pill" key={tag}>
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  {deal && (
                    <div className="dp-deal">
                      <strong>套餐参考 · {deal.title}</strong>
                      <span>¥{deal.price}（约 ¥{deal.perPerson}/人）</span>
                    </div>
                  )}

                  <div className="meal-actions">
                    <button
                      type="button"
                      className={`meal-choose-btn ${selected ? 'is-chosen' : ''}`}
                      disabled={!!busy || selected}
                      onClick={() => void request(place.id)}
                    >
                      {selected ? (
                        <>
                          <Check size={13} /> 已选定
                        </>
                      ) : (
                        '选这家'
                      )}
                    </button>

                    <button
                      type="button"
                      className="meal-link-btn"
                      onClick={() =>
                        visit(
                          'https://uri.amap.com/marker?position=' +
                            place.longitude +
                            ',' +
                            place.latitude +
                            '&name=' +
                            encodeURIComponent(place.name),
                        )
                      }
                    >
                      <MapPin size={13} /> 导航
                    </button>

                    {!desktop && (
                      <button
                        type="button"
                        className="meal-link-btn"
                        onClick={() =>
                          visit(
                            'https://www.bing.com/search?q=' +
                              encodeURIComponent('site:dianping.com ' + (place.city || '') + ' ' + place.name),
                          )
                        }
                      >
                        大众点评 <ExternalLink size={12} />
                      </button>
                    )}

                    {desktop && (
                      <DianpingLookup city={place.city || trip.draft.destination} name={review?.label || place.name} />
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
