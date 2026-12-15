import { buildDeterministicRouteGuide, extractDirectionSteps, formatDistance, shortStopLabel } from './route-guide';
import { buildPreTripTimeline } from './pre-trip-actions';
import { dayRouteStops, routeDirectionQuery, suggestedRouteMode } from './route-map';
import { savedDirection } from './directions';
import { isScheduledTransport, transportModeLabels } from './transport-mode';
import { routeLabel } from './trip-route';
import { tripBudgetOverview } from './trip-budget';
import { discoverWorkspaceHotels } from './hotel-workspace';
import { nightsBetween } from './dates';
import { budgetKnownAmount, type DayRouteGuide, type SavedTrip, type TravelPlan } from './types';

export type BookletOptions = {
  includeMap?: boolean;
  includePrep?: boolean;
  includeBudget?: boolean;
  /** Render floating top navigation bar for downloaded standalone HTML (default true; false inside modal preview). */
  standalone?: boolean;
};

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Sunlit Mediterranean Editorial Print Palette
const MODE_COLOR: Record<string, string> = {
  transit: '#1F6091',
  walking: '#4D7352',
  driving: '#2E6B8A',
  shuttle: '#2E6B8A',
  special_bus: '#2E6B8A',
  rail: '#C2613B',
  air: '#C2613B',
  coach: '#C2613B',
  ferry: '#1F6091',
};

function dayAct(start: string): { key: 'morning' | 'afternoon' | 'evening'; label: string } {
  const hour = Number(start.split(':')[0]);
  if (!Number.isFinite(hour) || hour < 12) return { key: 'morning', label: '上 午' };
  if (hour < 18) return { key: 'afternoon', label: '午 后' };
  return { key: 'evening', label: '傍 晚' };
}

function itemTier(category: TravelPlan['days'][number]['items'][number]['category']): 'feature' | 'accent' | 'transit' {
  if (category === 'sight') return 'feature';
  if (category === 'transport') return 'transit';
  return 'accent';
}

function formatCnDate(iso: string, includeYear = false): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const [, y, m, d] = match;
  return includeYear ? `${y} 年 ${Number(m)} 月 ${Number(d)} 日` : `${Number(m)} 月 ${Number(d)} 日`;
}

function formatShortDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  return `${match[2]}/${match[3]}`;
}

function formatWeekday(iso: string): string {
  try {
    return new Date(`${iso}T12:00:00+08:00`).toLocaleDateString('zh-CN', { weekday: 'long', timeZone: 'Asia/Shanghai' });
  } catch {
    return '';
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Compact, zero-overlap editorial route plate designed specifically for A4 print. */
function renderDaySchematicSvg(trip: SavedTrip, dayIndex: number, guide: DayRouteGuide): string {
  const stops = dayRouteStops(trip, dayIndex);
  if (!stops.length) return '';
  const width = 760;
  const twoRows = stops.length > 5;
  const height = twoRows ? 210 : 142;
  const stopMap = new Map((guide.stops || []).map(stop => [stop.order, stop]));

  // Clean architectural layout: single graceful horizontal ribbon (<=5 stops)
  // or balanced 2-row serpentine journey (>5 stops) — guarantees zero pin or label collisions on paper.
  const padX = 72;
  const usableW = width - padX * 2;
  const nodes = stops.map((stop, index) => {
    let x: number;
    let y: number;
    let labelSide: 'top' | 'bottom';
    if (!twoRows) {
      x = stops.length === 1 ? width / 2 : padX + (usableW * index) / (stops.length - 1);
      y = 70 + (index % 2 === 0 ? -4 : 4);
      labelSide = 'bottom';
    } else {
      const topCount = Math.ceil(stops.length / 2);
      const bottomCount = stops.length - topCount;
      const isTop = index < topCount;
      const col = isTop ? index : bottomCount - 1 - (index - topCount);
      const countInRow = isTop ? topCount : bottomCount;
      x = countInRow <= 1 ? width / 2 : padX + (usableW * col) / (countInRow - 1);
      y = isTop ? 62 : 148;
      labelSide = isTop ? 'top' : 'bottom';
    }
    const sg = stopMap.get(index + 1);
    const label = sg?.label || shortStopLabel(stop.name);
    return { order: index + 1, category: stop.category, x, y, label, labelSide };
  });

  const markersSvg = Object.entries(MODE_COLOR).map(([mode, color]) =>
    `<marker id="b-arrow-${dayIndex}-${mode}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 1 2.2 L 8.5 5 L 1 7.8 z" fill="${color}"/></marker>`,
  ).join('');

  const arcsSvg = stops.slice(1).map((to, index) => {
    const from = stops[index];
    const a = nodes[index];
    const b = nodes[index + 1];
    if (!a || !b) return '';
    const mode = suggestedRouteMode(from, to, trip.draft.transport, trip);
    const query = routeDirectionQuery(trip, from, to);
    const record = query ? savedDirection(trip.directions, query) : undefined;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.max(1, Math.hypot(dx, dy));
    // Gentle arch above the line for horizontal segments; outward curve for row turn
    const isRowTurn = Math.abs(dy) > 40;
    const cx = isRowTurn
      ? Math.max(a.x, b.x) + 34
      : (a.x + b.x) / 2;
    const cy = isRowTurn
      ? (a.y + b.y) / 2
      : (a.y + b.y) / 2 - (a.y < 100 ? 22 : -22);
    const mx = 0.25 * a.x + 0.5 * cx + 0.25 * b.x;
    const my = 0.25 * a.y + 0.5 * cy + 0.25 * b.y;
    const color = MODE_COLOR[mode] || '#1F6091';
    const dashed = isScheduledTransport(mode) || mode === 'walking' || !record || record.status === 'error';
    const steps = extractDirectionSteps(record);
    const fallbackPill = (() => {
      if (isScheduledTransport(mode)) return transportModeLabels[mode] || '高铁';
      const mins = record?.duration != null ? `${Math.max(1, Math.round(record.duration / 60))}分` : '';
      const line = steps.find(s => s.kind === 'subway' || s.kind === 'bus')?.label.replace(/^(?:轨道交通|地铁)/, '');
      if (line) return [line, mins].filter(Boolean).join(' · ');
      const mLabel = mode === 'walking' ? '步行' : mode === 'driving' ? '驾车' : '公交';
      return [mLabel, mins || (record?.distance != null ? formatDistance(record.distance) : '')].filter(Boolean).join(' · ');
    })();
    const rawPill = guide.legs[index]?.pill?.trim() || fallbackPill;
    const pill = rawPill.length > 14 ? `${rawPill.slice(0, 13)}…` : rawPill;
    const pw = Math.min(138, Math.max(48, pill.length * 9 + 16));
    const pillSvg = pill && dist >= 70
      ? `<g transform="translate(${mx.toFixed(1)},${my.toFixed(1)})"><rect x="${(-pw / 2).toFixed(1)}" y="-9" width="${pw.toFixed(1)}" height="18" rx="2" fill="#FFFFFF" stroke="#DDD4C6" stroke-width="0.8"/><text x="0" y="3.1" text-anchor="middle" font-size="9" font-weight="500" fill="${color}">${esc(pill)}</text></g>`
      : '';

    // Shorten line start/end slightly so arrows meet circle rim cleanly
    const rPad = 15;
    const sx = a.x + ((cx - a.x) / Math.max(1, Math.hypot(cx - a.x, cy - a.y))) * rPad;
    const sy = a.y + ((cy - a.y) / Math.max(1, Math.hypot(cx - a.x, cy - a.y))) * rPad;
    const ex = b.x - ((b.x - cx) / Math.max(1, Math.hypot(b.x - cx, b.y - cy))) * (rPad + 2);
    const ey = b.y - ((b.y - cy) / Math.max(1, Math.hypot(b.x - cx, b.y - cy))) * (rPad + 2);

    return `<path d="M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}" fill="none" stroke="${color}" stroke-width="1.4" ${dashed ? 'stroke-dasharray="4.5 3.5"' : ''} stroke-linecap="round" marker-end="url(#b-arrow-${dayIndex}-${mode})"/>${pillSvg}`;
  }).join('');

  const nodesSvg = nodes.map(node => {
    const isStayOrHub = node.category === 'hotel' || node.category === 'transport';
    const labelY = node.labelSide === 'top' ? node.y - 22 : node.y + 29;
    return `<g>
      <circle cx="${node.x.toFixed(1)}" cy="${node.y.toFixed(1)}" r="12.5" fill="${isStayOrHub ? '#FFFFFF' : '#1F6091'}" stroke="#1F6091" stroke-width="1.5"/>
      <text class="svg-num" x="${node.x.toFixed(1)}" y="${(node.y + 3.8).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="${isStayOrHub ? '#1F6091' : '#FFFFFF'}">${node.order}</text>
      <text x="${node.x.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="500" fill="#1A2733">${esc(node.label)}</text>
    </g>`;
  }).join('');

  return `<svg class="schematic-svg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(guide.headline)}">
    <defs>${markersSvg}</defs>
    <rect x="0" y="0" width="${width}" height="${height}" fill="#FAF6EF"/>
    <rect x="7" y="7" width="${width - 14}" height="${height - 14}" fill="none" stroke="#E4DACB" stroke-width="0.75"/>
    ${arcsSvg}
    ${nodesSvg}
  </svg>`;
}

/** Generate a museum-grade Mediterranean editorial A4 travel monograph (HTML + print-to-PDF). */
export function tripBookletHtml(trip: SavedTrip, options: BookletOptions = {}): string {
  const { includeMap = true, includePrep = true, includeBudget = true, standalone = true } = options;
  const { draft, plan } = trip;
  const budget = tripBudgetOverview(trip);
  const timeline = buildPreTripTimeline(trip, trip.checks);
  const hotels = discoverWorkspaceHotels(trip);
  const selectedHotel = hotels.find(h => h.selected);
  const money = (value: number | null | undefined) => (value == null ? '待核' : `¥${Math.round(value).toLocaleString('zh-CN')}`);
  const sameYear = draft.startDate.slice(0, 4) === draft.endDate.slice(0, 4);
  const totalNights = Math.max(0, nightsBetween(draft.startDate, draft.endDate) || plan.stay.nights || Math.max(0, plan.days.length - 1));
  const perPerson = budget.hasKnownAmount && draft.travelers > 1 ? Math.round(budget.amount / draft.travelers) : null;

  const stayHeadline = selectedHotel
    ? selectedHotel.name
    : (plan.stay.area || '待定');
  const staySub = selectedHotel
    ? [
        selectedHotel.roomName,
        selectedHotel.nightlyPrice != null ? `${money(selectedHotel.nightlyPrice)}/晚` : '',
        selectedHotel.booked ? '已预订' : '',
      ].filter(Boolean).join(' · ')
    : (totalNights > 0 ? `${totalNights} 晚建议片区` : '当日往返');

  // Day-by-day index table on Page 1 — use clean route stop labels instead of raw street addresses
  const indexRowsHtml = plan.days.map((day, idx) => {
    const savedGuide = trip.routeGuides?.[day.date];
    const stopLabels = savedGuide?.stops?.length
      ? savedGuide.stops.map(s => s.label)
      : dayRouteStops(trip, idx).map(s => shortStopLabel(s.name));
    const highlights = stopLabels
      .filter((v, i, arr) => v && arr.indexOf(v) === i)
      .slice(0, 5)
      .join(' · ');
    return `<a class="toc-row" href="#day-${idx + 1}">
      <span class="toc-day">DAY ${pad2(idx + 1)}</span>
      <span class="toc-date">${esc(formatShortDate(day.date))}</span>
      <span class="toc-main">
        <strong>${esc(day.theme)}</strong>
        ${highlights ? `<small>${esc(highlights)}</small>` : ''}
      </span>
    </a>`;
  }).join('');

  // Budget ledger rows (accurate formatting — no misleading trailing '+' on known totals)
  const budgetRowsHtml = plan.budget.map(row => {
    const known = budgetKnownAmount(row);
    const hasMissing = row.amount == null && (Boolean(row.unpricedItems?.length) || known === 0);
    const amtText = row.amount != null
      ? money(row.amount)
      : known > 0
        ? `${money(known)}${hasMissing ? '+' : ''}`
        : '待核';
    return `<tr>
      <td class="td-cat">${esc(row.category)}</td>
      <td class="td-note">${esc(row.note)}</td>
      <td class="td-amt">${esc(amtText)}</td>
    </tr>`;
  }).join('');

  const budgetBlockHtml = includeBudget && plan.budget.length ? `<section class="dossier-block" id="budget">
    <div class="block-kicker">
      <span>预算明细 · BUDGET</span>
      <em>${draft.travelers} 人全程${perPerson ? ` · 人均约 ${money(perPerson)}` : ''}</em>
    </div>
    <table class="budget-table">
      <thead><tr><th>类目</th><th>说明</th><th class="th-amt">预计金额</th></tr></thead>
      <tbody>${budgetRowsHtml}</tbody>
      <tfoot>
        <tr>
          <td colspan="2" class="tf-label">全程预计合计</td>
          <td class="tf-total">${budget.hasKnownAmount ? money(budget.amount) : '待估算'}</td>
        </tr>
      </tfoot>
    </table>
  </section>` : '';

  // Day spreads — one refined monograph spread per day
  const daysHtml = plan.days.map((day, dayIndex) => {
    const savedGuide = trip.routeGuides?.[day.date];
    const fallback = buildDeterministicRouteGuide(trip, dayIndex);
    const guide = savedGuide && savedGuide.legs.length === fallback.legs.length
      ? { ...savedGuide, stops: savedGuide.stops?.length ? savedGuide.stops : fallback.stops, legs: savedGuide.legs.map((l, i) => ({ ...l, steps: l.steps?.length ? l.steps : fallback.legs[i]?.steps })) }
      : fallback;
    const svg = includeMap ? renderDaySchematicSvg(trip, dayIndex, guide) : '';
    const stops = dayRouteStops(trip, dayIndex);
    const stopOrderByItem = new Map<TravelPlan['days'][number]['items'][number], number>();
    stops.forEach((stop, idx) => {
      stop.items.forEach(item => { if (!stopOrderByItem.has(item)) stopOrderByItem.set(item, idx + 1); });
    });

    // Deduplicate stop numbers along the timeline so repeated stops (e.g. station transfers) never print 3, 3, 3.
    const seenOrders = new Set<number>();
    const itemsHtml = day.items.map((item, idx) => {
      const act = dayAct(item.start);
      const prevAct = idx > 0 ? dayAct(day.items[idx - 1].start).key : null;
      const showAct = act.key !== prevAct;
      const tier = itemTier(item.category);
      const rawOrder = stopOrderByItem.get(item);
      const displayOrder = rawOrder != null && !seenOrders.has(rawOrder) ? rawOrder : undefined;
      if (displayOrder != null) seenOrders.add(displayOrder);

      const nextItem = day.items[idx + 1];
      const matchingLeg = nextItem && guide.legs.find(leg =>
        (item.location && leg.from.includes(shortStopLabel(item.location))) ||
        (nextItem.location && leg.to.includes(shortStopLabel(nextItem.location))),
      );
      const bridgeText = item.category !== 'transport' && nextItem && nextItem.category !== 'transport' && matchingLeg
        ? (matchingLeg.pill || matchingLeg.steps?.slice(0, 2).map(s => s.label).join(' · ') || '')
        : '';

      const timeText = tier === 'feature' && item.end && item.end !== item.start
        ? `${item.start}–${item.end}`
        : item.start;

      const roleLabel = tier === 'feature'
        ? '<span class="role-mark is-sight">游览</span>'
        : item.category === 'meal'
          ? '<span class="role-mark is-meal">风味</span>'
          : item.category === 'hotel'
            ? '<span class="role-mark is-hotel">下榻</span>'
            : item.category === 'rest'
              ? '<span class="role-mark is-hotel">小憩</span>'
              : '<span class="role-mark is-transit">交通</span>';

      const costText = !item.costIncludedAt && item.cost != null && item.cost > 0 ? money(item.cost) : '';

      // Reflect selected real hotel on generic lodging cards
      const isGenericStayItem = item.category === 'hotel' && selectedHotel && /酒店|下榻|退房|入住|放行李/.test(`${item.title} ${item.location}`);
      const locDisplay = isGenericStayItem
        ? selectedHotel.name
        : (tier !== 'transit' && item.location && !item.title.includes(shortStopLabel(item.location)) ? item.location : '');

      const metaParts = [locDisplay, bridgeText ? `下程：${bridgeText}` : ''].filter(Boolean);

      return `${showAct ? `<div class="act-sep"><span>${act.label}</span><i></i></div>` : ''}
      <article class="ed-item tier-${tier}">
        <div class="ed-time-col">
          <time>${esc(timeText)}</time>
          ${displayOrder != null ? `<span class="ed-pin tier-${tier}">${displayOrder}</span>` : ''}
        </div>
        <div class="ed-body-col">
          <div class="ed-title-row">
            <h4>${esc(item.title)}</h4>
            ${roleLabel}
          </div>
          ${item.description ? `<p class="ed-desc">${esc(item.description)}</p>` : ''}
          ${metaParts.length ? `<div class="ed-meta">${esc(metaParts.join(' · '))}</div>` : ''}
        </div>
        <div class="ed-cost-col">${costText ? `<span>${esc(costText)}</span>` : ''}</div>
      </article>`;
    }).join('');

    return `<section class="sheet day-sheet" id="day-${dayIndex + 1}">
      <header class="day-masthead">
        <div class="day-masthead-left">
          <span class="day-num">${pad2(dayIndex + 1)}</span>
          <div>
            <div class="day-kicker">DAY ${pad2(dayIndex + 1)} · ${esc(formatCnDate(day.date, false))}${formatWeekday(day.date) ? ` · ${esc(formatWeekday(day.date))}` : ''}</div>
            <h2>${esc(day.theme)}</h2>
          </div>
        </div>
        <div class="day-masthead-right">
          <span>${stops.length ? `共 ${stops.length} 站` : `${day.items.length} 项安排`}</span>
        </div>
      </header>
      ${svg ? `<figure class="map-plate">${svg}<figcaption>${esc(guide.headline)}</figcaption></figure>` : ''}
      <div class="ed-timeline">${itemsHtml}</div>
    </section>`;
  }).join('');

  // Pre-trip actionable checklist — EXCLUDE passive travel tips (rendered separately as clean editorial notes!)
  const actionableItems = [
    ...timeline.now.map(item => ({ ...item, stage: '现在就订' })),
    ...timeline.weekBefore.map(item => ({ ...item, stage: '提前 1–2 周' })),
    ...timeline.eve.filter(item => item.detail !== '旅途贴士').map(item => ({ ...item, stage: '临行前' })),
  ];
  const travelTips = plan.tips.filter(t => t.trim());
  const hasPrepContent = actionableItems.length > 0 || plan.packing.length > 0 || travelTips.length > 0;

  const prepHtml = includePrep && hasPrepContent ? `<section class="sheet prep-sheet" id="prep">
    <header class="day-masthead">
      <div class="day-masthead-left">
        <span class="day-num is-appendix">备</span>
        <div>
          <div class="day-kicker">PRACTICALITIES · 出发前准备</div>
          <h2>行前事项与行囊清单</h2>
        </div>
      </div>
      <div class="day-masthead-right">
        <span>${esc(routeLabel(draft))}</span>
      </div>
    </header>

    ${actionableItems.length ? `<div class="dossier-block">
      <div class="block-kicker">
        <span>行前待办 · ACTION LIST</span>
        <em>共 ${actionableItems.length} 项</em>
      </div>
      <ul class="action-grid">
        ${actionableItems.map(item => `<li class="${item.done ? 'is-done' : ''}">
          <span class="check-box" aria-hidden="true">${item.done ? '✓' : ''}</span>
          <div class="check-copy">
            <div class="check-head"><strong>${esc(item.title)}</strong><span class="stage-tag">${esc(item.stage)}</span></div>
            ${item.detail ? `<small>${esc(item.detail)}</small>` : ''}
          </div>
        </li>`).join('')}
      </ul>
    </div>` : ''}

    ${(plan.packing.length > 0 || travelTips.length > 0) ? `<div class="prep-lower-grid${plan.packing.length && travelTips.length ? '' : ' is-single'}">
      ${plan.packing.length ? `<div class="dossier-block">
        <div class="block-kicker">
          <span>行囊清单 · PACKING</span>
          <em>${plan.packing.length} 件</em>
        </div>
        <ul class="packing-grid">
          ${plan.packing.map(item => {
            const done = trip.packedItems?.includes(item) ?? false;
            return `<li class="${done ? 'is-done' : ''}"><span class="check-box" aria-hidden="true">${done ? '✓' : ''}</span><span>${esc(item)}</span></li>`;
          }).join('')}
        </ul>
      </div>` : ''}
      ${travelTips.length ? `<div class="dossier-block">
        <div class="block-kicker">
          <span>旅途手记 · NOTES</span>
          <em>实用提醒</em>
        </div>
        <ol class="notes-list">
          ${travelTips.map((tip, i) => `<li><span class="note-idx">${pad2(i + 1)}</span><p>${esc(tip)}</p></li>`).join('')}
        </ol>
      </div>` : ''}
    </div>` : ''}

    <footer class="colophon">
      <span class="colophon-line"></span>
      <p>拾途 · 便携行旅折页 · 票价与实时班次请以官方购票页为准</p>
    </footer>
  </section>` : '';

  const navLinks = [
    '<a href="#cover">卷首</a>',
    ...plan.days.map((_, i) => `<a href="#day-${i + 1}">第 ${i + 1} 天</a>`),
    ...(includePrep && hasPrepContent ? ['<a href="#prep">行前与行囊</a>'] : []),
  ].join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(plan.title)} · 拾途行旅折页</title>
<style>
  :root {
    --desk: #e9e2d8;
    --paper: #ffffff;
    --ivory: #faf6ef;
    --ink: #1a2733;
    --ink-2: #3f4e5c;
    --muted: #76828d;
    --accent: #1f6091;
    --terracotta: #c2613b;
    --olive: #4d7352;
    --rule: #e4dacb;
    --rule-soft: #efe9df;
    --font-serif: 'Palatino Linotype', 'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'STSong', Georgia, serif;
  }

  * {
    box-sizing: border-box;
    font-family: var(--font-serif);
    font-variant-numeric: lining-nums tabular-nums;
  }
  html { scroll-behavior: smooth; }
  body {
    margin: 0;
    background: var(--desk);
    color: var(--ink);
    font-size: 13.5px;
    line-height: 1.72;
    letter-spacing: 0.018em;
    -webkit-font-smoothing: antialiased;
  }

  /* Standalone-only top bar (omitted inside studio modal preview) */
  .screen-bar {
    position: sticky;
    top: 0;
    z-index: 20;
    background: rgba(251, 248, 243, 0.96);
    backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--rule);
  }
  .screen-bar-inner {
    max-width: 794px;
    margin: 0 auto;
    padding: 10px 20px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .screen-nav { display: flex; flex-wrap: wrap; gap: 16px; }
  .screen-nav a {
    color: var(--muted);
    text-decoration: none;
    font-size: 12.5px;
    letter-spacing: 0.06em;
  }
  .screen-nav a:hover { color: var(--accent); }
  .print-btn {
    border: 1px solid var(--accent);
    background: var(--accent);
    color: #fff;
    padding: 6px 16px;
    border-radius: 999px;
    font-size: 12px;
    letter-spacing: 0.06em;
    cursor: pointer;
  }
  .print-btn:hover { background: #164970; }

  /* Drafting desk container — each .sheet represents one true A4 printed page */
  .monograph {
    max-width: 794px;
    margin: 0 auto;
    padding: 22px 16px 40px;
    display: flex;
    flex-direction: column;
    gap: 22px;
  }

  .sheet {
    background: var(--paper);
    border: 1px solid #dfd6c8;
    box-shadow: 0 8px 28px rgba(26, 39, 51, 0.08);
    padding: 44px 48px 40px;
    min-height: 980px;
    display: flex;
    flex-direction: column;
  }

  /* =====================================================================
     PAGE 1: COVER FRONTISPIECE & EXECUTIVE DOSSIER
     ===================================================================== */
  .masthead-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-bottom: 11px;
    border-top: 2px solid var(--accent);
    border-bottom: 1px solid var(--rule);
    padding-top: 10px;
    margin-bottom: 30px;
    font-size: 11px;
    letter-spacing: 0.16em;
    color: var(--muted);
  }
  .brand-lockup {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--ink);
    font-weight: 600;
  }
  .issue-tag {
    color: var(--terracotta);
    letter-spacing: 0.14em;
  }

  .cover-title-block {
    margin-bottom: 26px;
  }
  .cover-title-block h1 {
    margin: 0 0 10px;
    font-size: 32px;
    font-weight: 600;
    line-height: 1.28;
    letter-spacing: 0.04em;
    color: var(--ink);
  }
  .cover-subtitle {
    margin: 0 0 20px;
    font-size: 13.5px;
    color: var(--muted);
    letter-spacing: 0.06em;
  }
  .cover-subtitle em {
    font-style: italic;
    color: var(--terracotta);
  }
  .cover-lede {
    margin: 0;
    padding: 2px 0 2px 16px;
    border-left: 2px solid var(--terracotta);
    font-size: 14px;
    line-height: 1.85;
    color: var(--ink-2);
  }

  /* 4-Column Architectural Trip Ledger */
  .facts-ledger {
    display: grid;
    grid-template-columns: 1fr 1.1fr 1.55fr 1fr;
    gap: 16px;
    padding: 16px 0;
    margin: 0 0 26px;
    border-top: 1px solid var(--ink);
    border-bottom: 1px solid var(--rule);
  }
  .fact-cell {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .fact-cell span {
    font-size: 10px;
    letter-spacing: 0.16em;
    color: var(--muted);
  }
  .fact-cell strong {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--ink);
    line-height: 1.45;
  }
  .fact-cell small {
    font-size: 11px;
    color: var(--muted);
    line-height: 1.4;
  }
  .fact-cell.is-budget strong {
    color: var(--accent);
    font-size: 15px;
  }

  /* Shared Dossier Block Heading */
  .dossier-block {
    margin-bottom: 24px;
  }
  .dossier-block:last-of-type { margin-bottom: 0; }
  .block-kicker {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding-bottom: 7px;
    margin-bottom: 12px;
    border-bottom: 1px solid var(--rule);
  }
  .block-kicker span {
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.16em;
    color: var(--terracotta);
  }
  .block-kicker em {
    font-style: normal;
    font-size: 11.5px;
    color: var(--muted);
  }

  /* Itinerary Table of Contents */
  .toc-list {
    display: flex;
    flex-direction: column;
  }
  .toc-row {
    display: grid;
    grid-template-columns: 62px 52px minmax(0, 1fr);
    gap: 12px;
    align-items: baseline;
    padding: 9px 0;
    border-bottom: 1px solid var(--rule-soft);
    text-decoration: none;
    color: inherit;
  }
  .toc-row:last-child { border-bottom: none; }
  .toc-day {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.1em;
    color: var(--accent);
  }
  .toc-date {
    font-size: 12px;
    color: var(--muted);
  }
  .toc-main strong {
    display: block;
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
  }
  .toc-main small {
    display: block;
    font-size: 11.5px;
    color: var(--muted);
    margin-top: 2px;
  }

  /* Editorial Budget Ledger Table */
  .budget-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12.5px;
  }
  .budget-table th {
    text-align: left;
    padding: 6px 0 8px;
    font-size: 10.5px;
    font-weight: 500;
    letter-spacing: 0.12em;
    color: var(--muted);
    border-bottom: 1px solid var(--rule);
  }
  .budget-table th.th-amt { text-align: right; }
  .budget-table td {
    padding: 8px 0;
    border-bottom: 1px solid var(--rule-soft);
    vertical-align: top;
  }
  .budget-table tr { break-inside: avoid; }
  .td-cat {
    font-weight: 600;
    color: var(--ink);
    white-space: nowrap;
    padding-right: 16px;
    width: 110px;
  }
  .td-note {
    color: var(--ink-2);
    padding-right: 16px;
  }
  .td-amt {
    text-align: right;
    color: var(--ink);
    font-weight: 500;
    white-space: nowrap;
    width: 88px;
  }
  .budget-table tfoot td {
    border-top: 1px solid var(--ink);
    border-bottom: none;
    padding-top: 10px;
  }
  .tf-label {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .tf-total {
    text-align: right;
    font-size: 15.5px;
    font-weight: 600;
    color: var(--accent);
    white-space: nowrap;
  }

  /* =====================================================================
     DAY CHAPTER SPREADS
     ===================================================================== */
  .day-masthead {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 16px;
    padding-bottom: 14px;
    margin-bottom: 18px;
    border-bottom: 1px solid var(--ink);
  }
  .day-masthead-left {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .day-num {
    font-size: 38px;
    font-weight: 400;
    line-height: 1;
    color: var(--accent);
    letter-spacing: -0.02em;
    padding-right: 14px;
    border-right: 1px solid var(--rule);
  }
  .day-num.is-appendix {
    font-size: 28px;
    color: var(--terracotta);
  }
  .day-kicker {
    font-size: 10.5px;
    letter-spacing: 0.14em;
    color: var(--terracotta);
    margin-bottom: 3px;
  }
  .day-masthead h2 {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
    letter-spacing: 0.03em;
    color: var(--ink);
  }
  .day-masthead-right {
    font-size: 11.5px;
    color: var(--muted);
    letter-spacing: 0.06em;
    white-space: nowrap;
  }

  /* Cartographic Route Plate */
  .map-plate {
    margin: 0 0 18px;
    break-inside: avoid;
  }
  .schematic-svg {
    display: block;
    width: 100%;
    height: auto;
    border: 1px solid var(--rule);
  }
  .map-plate figcaption {
    margin-top: 6px;
    text-align: center;
    font-size: 11.5px;
    font-style: italic;
    color: var(--muted);
    letter-spacing: 0.03em;
  }

  /* Editorial 3-Column Timetable — Zero Rounded Boxes */
  .ed-timeline {
    display: flex;
    flex-direction: column;
  }
  .act-sep {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 14px 0 4px;
    break-after: avoid;
  }
  .act-sep:first-child { margin-top: 2px; }
  .act-sep span {
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.22em;
    color: var(--muted);
  }
  .act-sep i {
    flex: 1;
    height: 1px;
    background: var(--rule);
  }

  .ed-item {
    display: grid;
    grid-template-columns: 92px minmax(0, 1fr) 56px;
    gap: 14px;
    padding: 10px 0;
    border-bottom: 1px solid var(--rule-soft);
    align-items: start;
    break-inside: avoid;
  }
  .ed-item:last-child { border-bottom: none; }
  .ed-item.tier-feature {
    padding: 12px 0;
  }
  .ed-item.tier-transit {
    padding: 7px 0;
  }

  .ed-time-col {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
    padding-top: 2px;
  }
  .ed-time-col time {
    font-size: 12px;
    font-weight: 500;
    color: var(--terracotta);
    letter-spacing: 0.02em;
    white-space: nowrap;
  }
  .ed-item.tier-transit .ed-time-col time {
    font-size: 11.5px;
    color: var(--muted);
  }
  .ed-pin {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: 999px;
    background: var(--accent);
    color: #fff;
    font-size: 10.5px;
    font-weight: 600;
  }
  .ed-pin.tier-transit {
    background: transparent;
    color: var(--accent);
    border: 1px solid var(--accent);
  }
  .ed-pin.tier-accent {
    background: var(--terracotta);
  }

  .ed-title-row {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
  }
  .ed-item h4 {
    margin: 0;
    font-size: 14.5px;
    font-weight: 600;
    color: var(--ink);
    letter-spacing: 0.02em;
  }
  .ed-item.tier-feature h4 {
    font-size: 15.5px;
  }
  .ed-item.tier-transit h4 {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .role-mark {
    font-size: 10px;
    letter-spacing: 0.1em;
    font-weight: 500;
  }
  .role-mark.is-sight { color: var(--accent); }
  .role-mark.is-meal { color: var(--terracotta); }
  .role-mark.is-hotel { color: var(--olive); }
  .role-mark.is-transit { color: var(--muted); }

  .ed-desc {
    margin: 4px 0 0;
    font-size: 12.5px;
    line-height: 1.7;
    color: var(--ink-2);
  }
  .ed-item.tier-transit .ed-desc {
    font-size: 11.5px;
    color: var(--muted);
  }
  .ed-meta {
    margin-top: 4px;
    font-size: 11px;
    color: var(--muted);
  }

  .ed-cost-col {
    text-align: right;
    font-size: 12.5px;
    color: var(--ink-2);
    padding-top: 2px;
    white-space: nowrap;
  }
  .ed-item.tier-transit .ed-cost-col {
    font-size: 11.5px;
    color: var(--muted);
  }

  /* =====================================================================
     CLOSING PAGE: PRE-TRIP CHECKLIST & PRACTICALITIES
     ===================================================================== */
  .action-grid {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px 28px;
  }
  .action-grid li {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--rule-soft);
    break-inside: avoid;
  }
  .check-box {
    flex: none;
    width: 13px;
    height: 13px;
    margin-top: 4px;
    border: 1px solid #a89d8e;
    border-radius: 2px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 9.5px;
    line-height: 1;
    color: var(--olive);
    background: var(--paper);
  }
  li.is-done .check-box {
    border-color: var(--olive);
    background: #eef4ef;
  }
  .check-copy { min-width: 0; flex: 1; }
  .check-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }
  .check-head strong {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
  }
  .stage-tag {
    flex: none;
    font-size: 10px;
    color: var(--terracotta);
    letter-spacing: 0.06em;
  }
  .check-copy small {
    display: block;
    margin-top: 2px;
    font-size: 11.5px;
    color: var(--muted);
    line-height: 1.55;
  }

  .prep-lower-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 32px;
    margin-top: 6px;
  }
  .prep-lower-grid.is-single {
    grid-template-columns: 1fr;
  }
  .packing-grid {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 9px 16px;
  }
  .packing-grid li {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    font-size: 12.5px;
    color: var(--ink-2);
    break-inside: avoid;
  }
  .packing-grid .check-box { margin-top: 3px; }

  .notes-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .notes-list li {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr);
    gap: 8px;
    align-items: baseline;
    break-inside: avoid;
  }
  .note-idx {
    font-size: 11px;
    font-weight: 600;
    color: var(--terracotta);
    letter-spacing: 0.06em;
  }
  .notes-list p {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.68;
    color: var(--ink-2);
  }

  /* Quiet Editorial Colophon */
  .colophon {
    margin-top: auto;
    padding-top: 26px;
    text-align: center;
  }
  .colophon-line {
    display: block;
    width: 48px;
    height: 1px;
    margin: 0 auto 10px;
    background: var(--rule);
  }
  .colophon p {
    margin: 0;
    font-size: 10.5px;
    letter-spacing: 0.1em;
    color: var(--muted);
  }

  /* =====================================================================
     A4 PRINT / PDF EXPORT RULES
     ===================================================================== */
  @page {
    size: A4 portrait;
    margin: 14mm 15mm 15mm;
  }
  @media print {
    * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body {
      background: #ffffff;
      font-size: 12.5px;
    }
    .screen-bar { display: none !important; }
    .monograph {
      max-width: none;
      padding: 0;
      gap: 0;
    }
    .sheet {
      border: none;
      box-shadow: none;
      padding: 0;
      min-height: 0;
      break-after: page;
    }
    .sheet:last-child {
      break-after: auto;
    }
    .cover-title-block h1 { font-size: 28px; }
    .day-num { font-size: 32px; }
    .day-masthead h2 { font-size: 18.5px; }
    .ed-item { padding: 8px 0; }
    .ed-item.tier-feature { padding: 10px 0; }
  }
</style>
</head>
<body>
${standalone ? `<div class="screen-bar">
  <div class="screen-bar-inner">
    <nav class="screen-nav" aria-label="折页导航">${navLinks}</nav>
    <button class="print-btn" onclick="window.print()">打印 / 另存为 PDF</button>
  </div>
</div>` : ''}
<main class="monograph">
  <section class="sheet cover-sheet" id="cover">
    <div class="masthead-bar">
      <span class="brand-lockup">
        <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="7" r="3.2" fill="#C2613B"/>
          <path d="M2.5 13.5C5 11.6 7.5 11.6 10 13.5C12.5 15.4 15 15.4 17.5 13.5" stroke="#1F6091" stroke-width="1.9" stroke-linecap="round"/>
        </svg>
        <span>拾途 · 便携行旅折页</span>
      </span>
      <span class="issue-tag">${esc(draft.startDate.slice(0, 7).replace('-', '.'))} · ${plan.days.length} DAYS</span>
    </div>

    <div class="cover-title-block">
      <h1>${esc(plan.title)}</h1>
      <p class="cover-subtitle">
        ${esc(routeLabel(draft))} · <em>${esc(formatCnDate(draft.startDate, true))} – ${esc(formatCnDate(draft.endDate, !sameYear))}</em> · ${draft.travelers} 人同行
      </p>
      ${plan.summary ? `<p class="cover-lede">${esc(plan.summary)}</p>` : ''}
    </div>

    <div class="facts-ledger">
      <div class="fact-cell">
        <span>起止路线</span>
        <strong>${esc(routeLabel(draft))}</strong>
        <small>${esc(draft.transport || '按需接驳')}</small>
      </div>
      <div class="fact-cell">
        <span>行程周期</span>
        <strong>${plan.days.length} 天${totalNights > 0 ? ` ${totalNights} 晚` : ''}</strong>
        <small>${esc(formatShortDate(draft.startDate))} – ${esc(formatShortDate(draft.endDate))}</small>
      </div>
      <div class="fact-cell">
        <span>下榻安排</span>
        <strong>${esc(stayHeadline)}</strong>
        <small>${esc(staySub)}</small>
      </div>
      <div class="fact-cell is-budget">
        <span>全程预计</span>
        <strong>${budget.hasKnownAmount ? money(budget.amount) : '待估算'}</strong>
        <small>${perPerson ? `人均约 ${money(perPerson)}` : `${draft.travelers} 人参考`}</small>
      </div>
    </div>

    <section class="dossier-block">
      <div class="block-kicker">
        <span>日程索引 · ITINERARY</span>
        <em>共 ${plan.days.length} 日行程</em>
      </div>
      <div class="toc-list">${indexRowsHtml}</div>
    </section>

    ${budgetBlockHtml}

    ${!prepHtml ? `<footer class="colophon">
      <span class="colophon-line"></span>
      <p>拾途 · 便携行旅折页 · 票价与实时班次请以官方购票页为准</p>
    </footer>` : ''}
  </section>

  ${daysHtml}
  ${prepHtml}
</main>
</body>
</html>`;
}
