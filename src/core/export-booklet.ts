import bookletCss from './booklet.css?raw';
import bookletStylesheet from './booklet.css?url';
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

const DEFENSIVE_BUDGET_PATTERN = /程序统一预留|未发生的机动支出|不代表实际消费|不会被替换|未选定或缺少估算|团购未抵扣|按门店人均参考估算|参考区间|规划估算|指定日期票价|仅计必去|不含讲解|不含临时打车|尚无完整估算|仍需核查|不重复计入|待核|待查|待补价|以官方|以实际为准/;

function cleanBookletNote(text: string): string {
  return text
    .replace(/[（(][^（）()]{0,48}(?:待核|待查|待补价|未查价|暂缺|参考价|不含|以官方|以实际为准)[^（）()]{0,48}[）)]/g, '')
    .replace(/[；;，,。.]?\s*(?:不含|未含|团购未抵扣|程序统一预留|未发生的机动支出|其他酒店只作备选|其他城市的住宿不会被替换|指定日期[^；;。.]*仍需核查)[^；;。.]*[。.]?/g, '')
    .replace(/[；;，,、\s]*(?:价格|票价|房价|费用|班次|时刻|余票)?(?:暂缺|待核对|待核实|待核|待查|待补价|尚待确认)[。.]?/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[；;，,。.\s]+|[；;，,\s]+$/g, '')
    .trim();
}

/** Calm, reader-friendly budget line description for both the travel booklet and in-app budget view. */
export function calmBudgetNote(
  row: TravelPlan['budget'][number],
  trip: SavedTrip,
  selectedHotelName?: string,
  totalNights?: number,
): string {
  const cat = row.category || '';
  const raw = (row.note || '').trim();
  const nights = totalNights ?? Math.max(0, nightsBetween(trip.draft.startDate, trip.draft.endDate) || trip.plan.stay.nights || Math.max(0, trip.plan.days.length - 1));
  if (/机动|应急|备用/.test(cat)) return '旅途小开销与应急备用';
  if (/住宿|酒店/.test(cat)) {
    const stayName = selectedHotelName || trip.plan.stay.area;
    if (stayName) return `${stayName}${nights > 0 ? ` · ${nights} 晚` : ''}`;
    return nights > 0 ? `${nights} 晚住宿安排` : '行程住宿安排';
  }
  if (/往返|大交通|城际/.test(cat)) {
    if (!raw || DEFENSIVE_BUDGET_PATTERN.test(raw)) {
      return `${routeLabel(trip.draft)} · ${trip.draft.transport || '往返交通'}`;
    }
  }
  if (/餐饮|美食/.test(cat)) {
    if (!raw || DEFENSIVE_BUDGET_PATTERN.test(raw)) return '正餐与当地风味小吃';
  }
  if (/景区|门票|体验/.test(cat)) {
    if (!raw || DEFENSIVE_BUDGET_PATTERN.test(raw)) return '行程内主要景点门票';
  }
  if (/市内交通|短途/.test(cat)) {
    if (!raw || DEFENSIVE_BUDGET_PATTERN.test(raw)) return '市内地铁、公交与短途接驳';
  }
  const cleaned = cleanBookletNote(raw);
  return cleaned || '行程预计消费';
}

const DEFENSIVE_TIP_PATTERN = /(?:价格|票价|房价|班次|余票|时刻|路线耗时)(?:待核|待查|待确认|暂未获取)|以官方购票页为准|未查到实时价格|未能读取网页/;

/** Generate a museum-grade Mediterranean editorial A4 travel monograph (HTML + print-to-PDF). */
export function tripBookletHtml(trip: SavedTrip, options: BookletOptions = {}): string {
  // srcdoc inherits the desktop CSP. Load the packaged stylesheet there,
  // but embed its contents for a portable, offline HTML file.
  const { includeMap = true, includePrep = true, includeBudget = true, standalone = true } = options;
  const { draft, plan } = trip;
  const budget = tripBudgetOverview(trip);
  const timeline = buildPreTripTimeline(trip, trip.checks);
  const hotels = discoverWorkspaceHotels(trip);
  const selectedHotel = hotels.find(h => h.selected);
  const money = (value: number | null | undefined) => (value == null ? '—' : `¥${Math.round(value).toLocaleString('zh-CN')}`);
  const sameYear = draft.startDate.slice(0, 4) === draft.endDate.slice(0, 4);
  const totalNights = Math.max(0, nightsBetween(draft.startDate, draft.endDate) || plan.stay.nights || Math.max(0, plan.days.length - 1));
  const perPerson = !budget.unknownCosts && budget.hasKnownAmount && draft.travelers > 1 ? Math.round(budget.amount / draft.travelers) : null;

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

  // Budget ledger rows — clean monograph presentation without audit jargon
  const budgetRowsHtml = plan.budget.map(row => {
    const known = budgetKnownAmount(row);
    const amtText = row.amount != null
      ? money(row.amount)
      : known > 0
        ? money(known)
        : '按实计';
    const noteText = calmBudgetNote(row, trip, selectedHotel?.name, totalNights);
    return `<tr>
      <td class="td-cat">${esc(row.category)}</td>
      <td class="td-note">${esc(noteText)}</td>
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
          <td colspan="2" class="tf-label">全程预计</td>
          <td class="tf-total">${budget.hasKnownAmount ? money(budget.amount) : '—'}</td>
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

  // Pre-trip actionable checklist — only concrete bookings & reservations (packing & notes have their own dedicated sections below)
  const actionableItems = [
    ...timeline.now.filter(item => item.kind === 'booking').map(item => ({ ...item, stage: '行前预订' })),
    ...timeline.weekBefore.filter(item => item.kind === 'booking').map(item => ({ ...item, stage: '提前预约' })),
  ];
  const travelTips = plan.tips.map(t => t.trim()).filter(t => t && !DEFENSIVE_TIP_PATTERN.test(t));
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
      <p>拾途 · Soulway · 便携行旅折页</p>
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
${standalone ? `<style>
${bookletCss}</style>` : `<link rel="stylesheet" href="${esc(bookletStylesheet)}">`}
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
        <svg width="16" height="16" viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <rect width="64" height="64" rx="15" fill="#173D5C"/>
          <circle cx="32" cy="40" r="8" fill="#D97248"/>
          <path d="M19.5 49.5V29a12.5 12.5 0 0 1 25 0v20.5Z" stroke="#FAF5EC" stroke-width="4"/>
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
        <span>预计花费</span>
        <strong>${budget.hasKnownAmount ? money(budget.amount) : '—'}</strong>
        <small>${perPerson ? `人均约 ${money(perPerson)}` : `${draft.travelers} 人全程`}</small>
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
      <p>拾途 · Soulway · 便携行旅折页</p>
    </footer>` : ''}
  </section>

  ${daysHtml}
  ${prepHtml}
</main>
</body>
</html>`;
}
