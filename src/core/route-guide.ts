import { savedDirection } from './directions';
import { dayRouteStops, routeDirectionQuery, suggestedRouteMode, type RouteStop } from './route-map';
import { isScheduledTransport, transportModeLabels } from './transport-mode';
import type { DayRouteGuide, Direction, DirectionStep, Place, RouteLegGuide, SavedTrip } from './types';

export type SchematicNode = {
  key: string;
  order: number;
  name: string;
  shortName: string;
  category: string;
  timeRange: string;
  x: number;
  y: number;
  place?: Place;
  labelSide: 'top' | 'bottom';
};

export function shortStopLabel(name: string): string {
  const cleaned = name
    .replace(/[（(][^）)]*(?:店|候选|待核|参考|估算|携程|周边|一带)[^）)]*[）)]/g, '')
    .replace(/[（(][^）)]*$/g, '')
    .replace(/^[\u4e00-\u9fa5]{2,3}(?:市)?[\u4e00-\u9fa5]{2,3}(?:区|县)(?=[\u4e00-\u9fa5]{2,})/, '')
    .replace(/^[\u4e00-\u9fa5]{2,3}(?:区|县)(?=[\u4e00-\u9fa5]{2,})/, '')
    .replace(/(?:历史文化街区|历史街区|风景名胜区|旅游景区|风景区)$/, m => m === '历史街区' || m === '历史文化街区' ? '' : '')
    .trim();
  const base = cleaned || name.trim();
  return base.length > 10 ? `${base.slice(0, 9)}…` : base;
}

export function formatDistance(meters: number | null | undefined): string {
  if (meters == null || !Number.isFinite(meters)) return '';
  if (meters < 1000) return `${Math.round(meters)} 米`;
  return `${(meters / 1000).toFixed(1)} 公里`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '';
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hours} 小时 ${rem} 分` : `${hours} 小时`;
}

export function geographicBearing(from: Place, to: Place): { direction: string; km: number } {
  const rad = Math.PI / 180;
  const dx = (to.longitude - from.longitude) * Math.cos(((from.latitude + to.latitude) / 2) * rad);
  const dy = to.latitude - from.latitude;
  const km = Math.hypot(dx, dy) * 111.32;
  const angle = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  const dirs = ['正北', '东北', '正东', '东南', '正南', '西南', '正西', '西北'];
  const direction = dirs[Math.round(angle / 45) % 8];
  return { direction, km: Math.round(km * 10) / 10 };
}

/** Extract clean, human-readable transit/road step pills from either structured `steps` or legacy saved `parts`. */
export function extractDirectionSteps(direction: Direction | undefined): DirectionStep[] {
  if (!direction || direction.status === 'error') return [];
  if (direction.steps?.length) return direction.steps;

  const steps: DirectionStep[] = [];
  let walkMeters = 0;
  let walkTarget = '';

  const flushWalk = () => {
    if (walkMeters >= 50 || walkTarget) {
      const distLabel = walkMeters >= 50 ? ` ${Math.round(walkMeters)}m` : '';
      const label = walkTarget ? `步行${distLabel}至${walkTarget}` : `步行${distLabel || ''}`.trim();
      steps.push({ kind: 'walk', label, ...(walkMeters > 0 ? { distance: walkMeters } : {}) });
    }
    walkMeters = 0;
    walkTarget = '';
  };

  if (direction.mode === 'transit') {
    for (const part of direction.parts) {
      if (part.kind === 'walking') {
        const m = part.name.match(/(\d+)\s*米/);
        if (m) walkMeters += Number(m[1]);
        const target = part.name.match(/到达([^\s，,。]{2,16})$/)?.[1];
        if (target && target !== '目的地') walkTarget = target;
      } else {
        flushWalk();
        const shortLine = part.name.replace(/\([^)]*\)/g, '').replace(/（[^）]*）/g, '').trim() || part.name;
        const isSubway = /地铁|轻轨|轨道|APM|磁浮|快线/i.test(part.name);
        const isRail = /高铁|动车|城际|铁路|火车/i.test(part.name);
        const prev = steps.at(-1);
        if (!prev || prev.label !== shortLine) {
          steps.push({ kind: isRail ? 'rail' : isSubway ? 'subway' : 'bus', label: shortLine.slice(0, 40) });
        }
      }
    }
    flushWalk();
    if (!steps.length && direction.distance != null) {
      steps.push({ kind: 'walk', label: `步行 ${formatDistance(direction.distance)}`, distance: direction.distance });
    }
    return steps.slice(0, 12);
  }

  if (direction.mode === 'walking') {
    return [{
      kind: 'walk',
      label: direction.distance != null ? `全程步行 ${formatDistance(direction.distance)}` : '步行前往',
      ...(direction.distance != null ? { distance: direction.distance } : {}),
      ...(direction.duration != null ? { duration: direction.duration } : {}),
    }];
  }

  // Driving: gather top distinct road names from step instructions
  const roads: string[] = [];
  for (const part of direction.parts) {
    const road = part.name.match(/沿([^\s向沿前往]{2,14}(?:路|街|大道|高速|环路|快速路|高架|桥|隧道))/)?.[1];
    if (road && !roads.includes(road) && roads.length < 3) roads.push(road);
  }
  return [{
    kind: 'drive',
    label: roads.length ? `驾车经 ${roads.join(' · ')}` : '驾车前往',
    ...(direction.distance != null ? { distance: direction.distance } : {}),
    ...(direction.duration != null ? { duration: direction.duration } : {}),
  }];
}

/** Format step chain into a crisp one-line Chinese route summary (deterministic fallback). */
export function summarizeLegSteps(mode: string, direction: Direction | undefined, from: RouteStop, to: RouteStop): string {
  if (!direction || direction.status === 'error') {
    if (isScheduledTransport(mode as never)) return `乘${transportModeLabels[mode as keyof typeof transportModeLabels] || '客运班次'}由 ${shortStopLabel(from.name)} 前往 ${shortStopLabel(to.name)}。`;
    return `${shortStopLabel(from.name)} 前往 ${shortStopLabel(to.name)}，具体路径待高德查询。`;
  }
  const steps = extractDirectionSteps(direction);
  const transitSteps = steps.filter(step => step.kind === 'subway' || step.kind === 'bus' || step.kind === 'rail');
  const metrics: string[] = [];
  if (direction.duration != null) metrics.push(`约 ${formatDuration(direction.duration)}`);
  if (direction.distance != null) metrics.push(formatDistance(direction.distance));
  if (direction.fare != null && direction.fare > 0) metrics.push(`车费约 ¥${direction.fare}`);
  if (direction.walkingDistance != null && direction.walkingDistance >= 200 && direction.mode === 'transit') {
    metrics.push(`累计步行 ${formatDistance(direction.walkingDistance)}`);
  }

  if (transitSteps.length) {
    const chain = transitSteps.map(step => {
      if (step.fromStop && step.toStop) return `${step.label}（${step.fromStop} → ${step.toStop}${step.viaStops ? ` · ${step.viaStops}站` : ''}）`;
      return step.label;
    }).join(' 换乘 ');
    return `搭乘 ${chain}${metrics.length ? `；${metrics.join('，')}` : ''}。`;
  }
  if (direction.mode === 'walking') {
    return `沿途步行前往${metrics.length ? `，${metrics.join('，')}` : ''}。`;
  }
  const roadNote = steps[0]?.label || '驾车直达';
  return `${roadNote}${metrics.length ? `，${metrics.join('，')}` : ''}。`;
}

/** Deterministic instant route guide directly built from Amap coordinates + directions (0 LLM calls). */
export function buildDeterministicRouteGuide(trip: SavedTrip, dayIndex: number): DayRouteGuide {
  const day = trip.plan.days[dayIndex];
  const stops = dayRouteStops(trip, dayIndex);
  const legs: RouteLegGuide[] = [];
  let totalDuration = 0;
  let totalWalking = 0;
  let totalFare = 0;
  let roadCount = 0;

  for (let index = 1; index < stops.length; index++) {
    const from = stops[index - 1];
    const to = stops[index];
    const mode = suggestedRouteMode(from, to, trip.draft.transport, trip);
    const same = !!from.place && !!to.place && from.place.longitude === to.place.longitude && from.place.latitude === to.place.latitude;
    const query = !same ? routeDirectionQuery(trip, from, to) : undefined;
    const record = query ? savedDirection(trip.directions, query) : undefined;
    const steps = extractDirectionSteps(record);
    if (record && record.status !== 'error') {
      roadCount++;
      if (record.duration != null) totalDuration += record.duration;
      if (record.mode === 'walking' && record.distance != null) totalWalking += record.distance;
      else if (record.walkingDistance != null) totalWalking += record.walkingDistance;
      if (record.fare != null) totalFare += record.fare;
    }
    const bearing = from.place && to.place && !same ? geographicBearing(from.place, to.place) : undefined;
    const tip = record?.duration && record.duration >= 4800
      ? '本段耗时较长，建议提前出发并预留候车换乘余量。'
      : record?.walkingDistance && record.walkingDistance >= 1500
        ? '本段步行量较大，建议穿轻便步行鞋或按需改乘网约车。'
        : bearing && bearing.km >= 0.4
          ? `直线向${bearing.direction}约 ${bearing.km} 公里。`
          : undefined;
    legs.push({
      from: from.name,
      to: to.name,
      mode,
      summary: same ? '起终点为同一位置，无需换乘。' : summarizeLegSteps(mode, record, from, to),
      ...(tip ? { tip } : {}),
      ...(steps.length ? { steps } : {}),
    });
  }

  const paceParts: string[] = [`${stops.length} 处主要地点`];
  if (roadCount > 0 && totalDuration > 0) paceParts.push(`市内移动约 ${formatDuration(totalDuration)}`);
  if (totalWalking >= 200) paceParts.push(`累计步行 ${formatDistance(totalWalking)}`);
  if (totalFare > 0) paceParts.push(`公共交通参考 ¥${totalFare}`);

  const stopNames = [...new Set(stops.map(stop => shortStopLabel(stop.name)))];
  const headline = day?.theme
    ? `${day.theme} · ${stopNames.slice(0, 4).join(' → ')}`
    : stopNames.slice(0, 4).join(' → ') || '当日路线概览';

  return {
    date: day?.date || `day-${dayIndex + 1}`,
    headline: headline.slice(0, 118),
    paceSummary: paceParts.join(' · '),
    generatedAt: new Date().toISOString(),
    source: 'amap',
    stops: stops.map((stop, idx) => ({ order: idx + 1, label: shortStopLabel(stop.name) })),
    legs,
  };
}

/** Anti-overlap geographic schematic layout: preserves true N/S/E/W orientation while preventing pin collisions. */
export function layoutSchematicNodes(
  stops: { key: string; order: number; name: string; category: string; timeRange: string; place?: Place }[],
  width = 820,
  height = 360,
): SchematicNode[] {
  if (!stops.length) return [];
  const padX = 104;
  const padY = 74;
  const located = stops.filter(stop => stop.place);

  // Check if stops span both a distant intercity origin (>35km) and multiple dense local stops,
  // or if there are >= 5 stops with unlocated items — in those cases a clean serpentine travel-ribbon
  // avoids crisscrossing arcs while staying 100% legible.
  let maxKm = 0;
  for (let i = 0; i < located.length; i++) {
    for (let j = i + 1; j < located.length; j++) {
      maxKm = Math.max(maxKm, geographicBearing(located[i].place!, located[j].place!).km);
    }
  }
  const useRibbon = stops.length >= 5 && (located.length < stops.length || maxKm > 35);

  const positions = new Map<string, { x: number; y: number }>();

  if (useRibbon) {
    const cols = Math.min(3, Math.ceil(stops.length / 2));
    const rows = Math.ceil(stops.length / cols);
    const usableW = width - padX * 2;
    const usableH = height - padY * 2;
    stops.forEach((stop, index) => {
      const row = Math.floor(index / cols);
      const posInRow = index % cols;
      const col = row % 2 === 0 ? posInRow : cols - 1 - posInRow;
      const itemsInRow = Math.min(cols, stops.length - row * cols);
      const x = itemsInRow === 1 ? width / 2 : padX + (usableW * col) / (cols - 1);
      const y = rows === 1 ? height / 2 : padY + 10 + (usableH - 20) * (row / (rows - 1));
      positions.set(stop.key, { x, y });
    });
  } else if (located.length >= 2) {
    const mercator = (p: Place) => ({
      x: p.longitude * Math.PI / 180,
      y: Math.log(Math.tan(Math.PI / 4 + p.latitude * Math.PI / 360)),
    });
    const rawPts = located.map(stop => ({ key: stop.key, ...mercator(stop.place!) }));
    const cx = rawPts.reduce((sum, p) => sum + p.x, 0) / rawPts.length;
    const cy = rawPts.reduce((sum, p) => sum + p.y, 0) / rawPts.length;

    const compressed = rawPts.map(p => {
      const dx = p.x - cx;
      const dy = p.y - cy;
      const r = Math.hypot(dx, dy);
      if (r < 1e-9) return { key: p.key, x: 0, y: 0 };
      const scaled = Math.pow(r, 0.52);
      return { key: p.key, x: (dx / r) * scaled, y: (dy / r) * scaled };
    });

    const minX = Math.min(...compressed.map(p => p.x));
    const maxX = Math.max(...compressed.map(p => p.x));
    const minY = Math.min(...compressed.map(p => p.y));
    const maxY = Math.max(...compressed.map(p => p.y));
    const spanX = Math.max(1e-7, maxX - minX);
    const spanY = Math.max(1e-7, maxY - minY);
    const usableW = width - padX * 2;
    const usableH = height - padY * 2;
    const scale = Math.min(usableW / spanX, usableH / spanY);
    const offsetX = (width - spanX * scale) / 2;
    const offsetY = (height - spanY * scale) / 2;

    for (const p of compressed) {
      positions.set(p.key, {
        x: offsetX + (p.x - minX) * scale,
        y: height - offsetY - (p.y - minY) * scale,
      });
    }
  }

  const nodes: SchematicNode[] = stops.map((stop, index) => {
    const pos = positions.get(stop.key) ?? {
      x: stops.length === 1 ? width / 2 : padX + ((width - padX * 2) * index) / (stops.length - 1),
      y: height / 2 + (index % 2 === 0 ? -24 : 24),
    };
    return {
      key: stop.key,
      order: stop.order,
      name: stop.name,
      shortName: shortStopLabel(stop.name),
      category: stop.category,
      timeRange: stop.timeRange,
      x: pos.x,
      y: pos.y,
      place: stop.place,
      labelSide: 'top',
    };
  });

  if (!useRibbon) {
    const minDx = 152;
    const minDy = 88;
    for (let iter = 0; iter < 36; iter++) {
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i], b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const overlapX = minDx - Math.abs(dx);
          const overlapY = minDy - Math.abs(dy);
          if (overlapX > 0 && overlapY > 0) {
            const signX = dx === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dx);
            const signY = dy === 0 ? (j % 2 === 0 ? 1 : -1) : Math.sign(dy);
            if (overlapX < overlapY) {
              const push = overlapX * 0.35;
              a.x -= signX * push;
              b.x += signX * push;
            } else {
              const push = overlapY * 0.35;
              a.y -= signY * push;
              b.y += signY * push;
            }
          }
        }
      }
      for (const node of nodes) {
        node.x = Math.max(padX, Math.min(width - padX, node.x));
        node.y = Math.max(padY, Math.min(height - padY, node.y));
      }
    }
  }

  for (const node of nodes) {
    node.labelSide = node.y > height * 0.56 ? 'bottom' : 'top';
  }
  return nodes;
}
