import { useState } from 'react';
import {
  BedDouble,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  CloudRain,
  CloudSun,
  Plane,
  Ticket,
  TrainFront,
  Utensils,
} from 'lucide-react';
import { railConflicts } from '../core/plan-consistency';
import { walkInOnly } from '../core/booking-workbench';
import { selectedHotel } from '../core/hotels';
import { segmentChoice } from '../core/lodging';
import { mealChoices } from '../core/dining';
import { budgetKnownAmount, expenseTotal, type SavedTrip, type TravelPlan } from '../core/types';
import { tripWeatherRows, type TripWeatherRow } from '../core/weather-evidence';
import TripWeather from './TripWeather';
import { money } from './format';

const PRIORITY_LABELS: Record<'high' | 'medium' | 'low', string> = {
  high: '优先处理',
  medium: '提前比较',
  low: '灵活安排',
};

const BUDGET_PALETTE = ['#245F89', '#4F88A8', '#C96A44', '#557A58', '#8999A6', '#B29F8A'];

function formatCompactWeather(row: TripWeatherRow, showCity: boolean) {
  const city = showCity && row.city ? `${row.city.replace(/(?:市|特别行政区)$/, '')} ` : '';
  if (row.status === 'forecast') {
    const d = row.day;
    const cond = row.provider || d.day === d.night ? d.day : `${d.day}转${d.night}`;
    const rain = d.rainChance !== undefined && d.rainChance >= 30 ? ` 降水${d.rainChance}%` : '';
    return `${city}${cond} ${d.nightTemp}–${d.dayTemp}°C${rain}`;
  }
  const fallback = { past: '已过', far: '临近可查', unknown_city: '待定', missing: '暂无预报', expired: '待更新' }[row.status];
  return `${city}${fallback}`;
}

export function DailyForecast({
  trip,
  date,
  onRefresh,
  onRain,
}: {
  trip: SavedTrip;
  date: string;
  onRefresh?: () => Promise<void>;
  onRain?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rows = tripWeatherRows(trip).filter(row => row.date === date && row.status !== 'past');
  if (!rows.length) return null;
  const rainy = rows.some(row => row.status === 'forecast' && (/雨|雪/.test(row.day.day) || (row.day.rainChance ?? 0) >= 50));
  const isTrend = rows.some(row => row.status === 'forecast' && row.trend);
  const summaryText = rows
    .map(row => formatCompactWeather(row, rows.length > 1))
    .join(' · ');

  return (
    <div className={`jw-wrap ${open ? 'is-open' : ''}`}>
      <div className="jw-bar">
        <button
          type="button"
          className={`jw-pill ${rainy ? 'is-rainy' : ''}`}
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
        >
          {rainy ? <CloudRain size={14} aria-hidden /> : <CloudSun size={14} aria-hidden />}
          <span>{summaryText}</span>
          {isTrend && <em className="jw-trend">远期趋势</em>}
          <ChevronDown size={13} className="jw-caret" aria-hidden />
        </button>
        {rainy && onRain && (
          <button type="button" className="jw-rain-btn" onClick={onRain}>
            问顾问如何避雨 <ChevronRight size={13} aria-hidden />
          </button>
        )}
      </div>
      {open && (
        <div className="jw-panel">
          <TripWeather trip={trip} onRefresh={onRefresh} />
        </div>
      )}
    </div>
  );
}

type Booking = TravelPlan['bookings'][number];

export function preparationBookings(trip: SavedTrip) {
  const segments = trip.plan.stay.segments;
  const stays = new Set(
    segments?.length
      ? segments.map(segment => segmentChoice(trip.plan, segment)?.booking.id)
      : [selectedHotel(trip)?.booking.id],
  );
  const rows = trip.plan.bookings.filter(
    b => b.category !== 'hotel' || stays.has(b.id) || trip.bookedIds.includes(b.id),
  );
  const done = rows.filter(b => trip.bookedIds.includes(b.id));
  const todo = rows.filter(b => !done.includes(b) && !walkInOnly(b));
  const priority = { high: 0, medium: 1, low: 2 };
  todo.sort((a, b) => priority[a.priority] - priority[b.priority]);
  return { todo, done, walkIn: rows.filter(b => !done.includes(b) && walkInOnly(b)) };
}

export function JourneyBookings({
  trip,
  view,
  onToggle,
  onDetail,
  onStay,
}: {
  trip: SavedTrip;
  view: 'travel' | 'prepare';
  onToggle: (id: string) => void;
  onDetail: (id: string) => void;
  onStay?: () => void;
}) {
  const [showDone, setShowDone] = useState(false);
  const [showWalkIn, setShowWalkIn] = useState(false);
  const travel = view === 'travel';
  const conflicts = new Set(railConflicts(trip.plan, trip.draft).map(issue => issue.booking.id));

  if (travel) {
    const rides = trip.plan.bookings.filter(b => b.category === 'transport');
    if (!rides.length) {
      return (
        <div className="jt-empty-card">
          <TrainFront size={18} aria-hidden />
          <p>暂无单独列出的大交通预订，市内接驳已在每日行程中标明。</p>
        </div>
      );
    }

    return (
      <div className="jt-ticket-stack">
        {rides.map(b => {
          const done = trip.bookedIds.includes(b.id);
          const hasConflict = conflicts.has(b.id);
          const option = b.options.find(o => o.selected) || b.options[0];
          const service = b.options.find(o => o.selected)?.transportService;
          const isAir = service?.mode === 'air' || /航班|机票|飞/.test(b.title);
          const ModeIcon = isAir ? Plane : TrainFront;
          const priceTypeLabel =
            option?.priceType === 'page' ? '参考报价' : option?.priceType === 'estimate' ? '预估' : '待查';

          return (
            <article className={`jt-ticket-card ${done ? 'is-booked' : ''} ${hasConflict ? 'has-conflict' : ''}`} key={b.id}>
              <div className="jt-ticket-head">
                <div className="jt-ticket-title">
                  <span className="jt-ticket-icon"><ModeIcon size={15} aria-hidden /></span>
                  <h3>{b.title}</h3>
                </div>
                <span className={`jt-status-pill ${done ? 'is-done' : hasConflict ? 'is-warn' : ''}`}>
                  {done ? '已预订' : hasConflict ? '时段冲突' : service ? '推荐班次' : '待选方案'}
                </span>
              </div>

              {hasConflict && (
                <p className="jt-conflict-bar">
                  <CircleAlert size={14} aria-hidden />
                  <span>当前车次与出发或到达时段冲突，建议更换。</span>
                </p>
              )}

              {service ? (
                <div className="jt-route-grid">
                  <div className="jt-endpoint">
                    <span className="jt-date">{service.departure.date}</span>
                    <strong className="jt-time">{service.departure.time}</strong>
                    <span className="jt-station">{service.departure.station}</span>
                  </div>
                  <div className="jt-middle">
                    <span className="jt-service-code">{service.serviceId}</span>
                    <span className="jt-track" aria-hidden />
                    <span className="jt-fare-class">{service.fareClass || (isAir ? '经济舱' : '二等座')}</span>
                  </div>
                  <div className="jt-endpoint is-end">
                    <span className="jt-date">{service.arrival.date}</span>
                    <strong className="jt-time">{service.arrival.time}</strong>
                    <span className="jt-station">{service.arrival.station}</span>
                  </div>
                </div>
              ) : (
                <div className="jt-unselected-box">
                  <p>{b.when || '尚未选定具体班次，可点右侧查看候选时刻与票价。'}</p>
                </div>
              )}

              <footer className="jt-ticket-footer">
                <div className="jt-price-summary">
                  {option?.priceText ? (
                    <>
                      <strong>{option.priceText}</strong>
                      <span className={`jt-price-badge type-${option.priceType}`}>{priceTypeLabel}</span>
                    </>
                  ) : (
                    <span className="jt-price-pending">{b.channel || '票价与渠道待确认'}</span>
                  )}
                </div>
                <div className="jt-ticket-actions">
                  <button type="button" className="jt-detail-btn" onClick={() => onDetail(b.id)}>
                    {service ? '查看与更换' : '选择方案'} <ChevronRight size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className={`jt-check-btn ${done ? 'is-booked' : ''}`}
                    aria-pressed={done}
                    onClick={() => onToggle(b.id)}
                  >
                    {done ? <CheckCircle2 size={14} aria-hidden /> : <Circle size={14} aria-hidden />}
                    {done ? '已预订' : '标记已订'}
                  </button>
                </div>
              </footer>
            </article>
          );
        })}
      </div>
    );
  }

  // Prepare view: unified warm-ivory pre-trip checklist
  const { todo, done, walkIn } = preparationBookings(trip);

  function renderPrepRow(b: Booking, compact = false) {
    const isDone = trip.bookedIds.includes(b.id);
    const isWalkIn = !isDone && walkInOnly(b);
    const option = b.options.find(o => o.selected);
    const date =
      b.category === 'hotel'
        ? undefined
        : trip.plan.days.find(d => d.items.some(i => i.bookingId === b.id))?.date;
    const detail = [
      date && !b.when.includes(date) && date,
      b.category !== 'transport' && option?.name !== b.title && option?.name,
      b.when,
    ]
      .filter(Boolean)
      .join(' · ');
    const Icon = b.category === 'hotel' ? BedDouble : b.category === 'transport' ? TrainFront : Ticket;

    return (
      <article className={`jp-todo-row ${isDone ? 'is-done' : ''} ${compact ? 'is-compact' : ''}`} key={b.id}>
        {!isWalkIn ? (
          <button
            type="button"
            className={`jp-check-circle ${isDone ? 'is-done' : ''}`}
            aria-pressed={isDone}
            aria-label={isDone ? `取消已预订 ${b.title}` : `标记已预订 ${b.title}`}
            onClick={() => onToggle(b.id)}
          >
            {isDone ? <CheckCircle2 size={18} aria-hidden /> : <Circle size={18} aria-hidden />}
          </button>
        ) : (
          <span className="jp-walkin-dot" aria-hidden><Icon size={15} /></span>
        )}

        <div className="jp-todo-body">
          <div className="jp-todo-top">
            {!isDone && !isWalkIn && (
              <span className={`jp-priority-pill is-${b.priority}`}>{PRIORITY_LABELS[b.priority]}</span>
            )}
            <h3>{b.title}</h3>
          </div>
          {conflicts.has(b.id) && (
            <p className="jp-todo-warn">与出发或到达时段冲突，建议更换车次。</p>
          )}
          <p className="jp-todo-meta">{detail || b.channel || '点击右侧查看预约与购票说明'}</p>
        </div>

        <div className="jp-todo-actions">
          {b.category === 'hotel' ? (
            onStay && (
              <button type="button" className="jp-action-btn" onClick={onStay}>
                查看酒店 <ChevronRight size={14} aria-hidden />
              </button>
            )
          ) : (
            <button type="button" className="jp-action-btn" onClick={() => onDetail(b.id)}>
              {isWalkIn ? '查看说明' : isDone ? '查看详情' : b.category === 'transport' ? '查看车次' : '去预约 / 详情'}
              <ChevronRight size={14} aria-hidden />
            </button>
          )}
        </div>
      </article>
    );
  }

  return (
    <div className="jp-bookings-wrap">
      {todo.length > 0 ? (
        <div className="jp-list-card">
          {todo.map(b => renderPrepRow(b))}
        </div>
      ) : (
        <div className="jp-all-done">
          <CheckCircle2 size={17} aria-hidden />
          <span>核心车票、酒店与需预约景点已全部处理完成。</span>
        </div>
      )}

      {done.length > 0 && (
        <div className="jp-fold-card">
          <button
            type="button"
            className="jp-fold-trigger"
            aria-expanded={showDone}
            onClick={() => setShowDone(v => !v)}
          >
            <span className="jp-fold-label">
              <CheckCircle2 size={15} aria-hidden /> 已完成预订
            </span>
            <span className="jp-fold-count">{done.length} 项</span>
            <ChevronDown size={15} className={`jp-fold-caret ${showDone ? 'is-open' : ''}`} aria-hidden />
          </button>
          {showDone && <div className="jp-fold-body">{done.map(b => renderPrepRow(b, true))}</div>}
        </div>
      )}

      {walkIn.length > 0 && (
        <div className="jp-fold-card">
          <button
            type="button"
            className="jp-fold-trigger"
            aria-expanded={showWalkIn}
            onClick={() => setShowWalkIn(v => !v)}
          >
            <span className="jp-fold-label">
              <Ticket size={15} aria-hidden /> 免费或无需提前预约
            </span>
            <span className="jp-fold-count">{walkIn.length} 处</span>
            <ChevronDown size={15} className={`jp-fold-caret ${showWalkIn ? 'is-open' : ''}`} aria-hidden />
          </button>
          {showWalkIn && <div className="jp-fold-body">{walkIn.map(b => renderPrepRow(b, true))}</div>}
        </div>
      )}
    </div>
  );
}

export function MealIndex({ trip, onDay }: { trip: SavedTrip; onDay: (index: number) => void }) {
  const [open, setOpen] = useState(false);
  const meals = trip.plan.days.flatMap((day, i) =>
    day.items
      .filter(item => item.category === 'meal')
      .map(item => {
        const data = mealChoices(trip, day.date, item);
        const pick = data?.options.find(o => o.place.id === data.selectedId) ?? data?.options[0];
        return {
          i,
          time: item.start,
          title: pick?.place.name || item.title,
          status: pick ? (data?.selectedId ? '已选' : '推荐') : '',
        };
      }),
  );
  if (!meals.length) return null;

  return (
    <section className="jm-index-card" aria-label="这趟吃什么">
      <button
        type="button"
        className="jm-index-trigger"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <div className="jm-index-head">
          <span className="jm-index-icon"><Utensils size={15} aria-hidden /></span>
          <div>
            <h3>这趟旅行吃什么</h3>
          </div>
        </div>
        <div className="jm-index-right">
          <span className="jm-index-count">{meals.length} 餐</span>
          <ChevronDown size={16} className={`jm-index-caret ${open ? 'is-open' : ''}`} aria-hidden />
        </div>
      </button>
      {open && (
        <div className="jm-index-list">
          {meals.map((m, key) => (
            <button type="button" className="jm-index-row" key={key} onClick={() => onDay(m.i)}>
              <span className="jm-index-day">第 {m.i + 1} 天 · {m.time}</span>
              <strong>{m.title}</strong>
              <span className={`jm-index-status ${m.status === '已选' ? 'is-selected' : ''}`}>
                {m.status || '待选'} <ChevronRight size={13} aria-hidden />
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export function CostBasis({ plan, missing }: { plan: TravelPlan; missing: number }) {
  const reference = plan.budget.reduce(
    (sum, row) =>
      sum +
      Math.min(
        budgetKnownAmount(row),
        expenseTotal((row.items || []).filter(line => line.priceType === 'reference')),
      ),
    0,
  );
  const total = plan.budget.reduce((sum, row) => sum + budgetKnownAmount(row), 0);

  return (
    <dl className="jb-basis-grid">
      <div className="jb-basis-tile">
        <dt>已查报价</dt>
        <dd>{money(reference)}</dd>
      </div>
      <div className="jb-basis-tile">
        <dt>预估费用</dt>
        <dd>{money(Math.max(0, total - reference))}</dd>
      </div>
      <div className={`jb-basis-tile ${missing > 0 ? 'is-pending' : ''}`}>
        <dt>待查项目</dt>
        <dd>{missing} 项</dd>
      </div>
    </dl>
  );
}

export function CategoryBreakdown({ plan }: { plan: TravelPlan }) {
  const rows = plan.budget.map((row, idx) => ({
    category: row.category,
    amount: budgetKnownAmount(row),
    incomplete: row.amount === null || row.incomplete || Boolean(row.unpricedItems?.length),
    color: BUDGET_PALETTE[idx % BUDGET_PALETTE.length],
  }));
  const totalKnown = rows.reduce((sum, r) => sum + r.amount, 0);
  if (!rows.length) return null;

  return (
    <div className="jb-breakdown" aria-label="费用构成">
      <div className="jb-breakdown-head">
        <h3>费用构成</h3>
        {totalKnown > 0 && <span>按已计入金额占比</span>}
      </div>
      <ul className="jb-bar-list">
        {rows.map((row, idx) => {
          const pct = totalKnown > 0 ? Math.round((row.amount / totalKnown) * 100) : 0;
          const barWidth = totalKnown > 0 && row.amount > 0 ? Math.max(4, Math.round((row.amount / totalKnown) * 100)) : 0;
          return (
            <li key={idx} className="jb-bar-row">
              <span className="jb-bar-name">
                <i style={{ background: row.color }} aria-hidden />
                {row.category}
              </span>
              <span className="jb-bar-track" aria-hidden>
                <span className="jb-bar-fill" style={{ width: `${barWidth}%`, background: row.color }} />
              </span>
              <span className="jb-bar-value">
                <strong>{row.amount > 0 ? money(row.amount) : row.incomplete ? '待查' : '¥0'}</strong>
                <small>{totalKnown > 0 && row.amount > 0 ? `${pct}%` : ''}</small>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
