import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Sparkles } from 'lucide-react';
import chinaMap from '../data/china-map.json';
import { CHINA_PROVINCE_CITIES, projectChinaCoord } from '../data/china-cities';
import type { FootprintEntry } from '../core/travel-footprints';
import { motionAllowed } from './motion';

type MapProvince = {
  code: string;
  name: string;
  shortName: string;
  path: string;
  cx: number;
  cy: number;
  bbox: [number, number, number, number];
};

type ViewBox = [number, number, number, number];

const FULL_W = chinaMap.width;
const FULL_H = chinaMap.height;
// Trim excess outer canvas margin so China + South China Sea inset fill the frame with generous poise
const FULL_VB: ViewBox = [24, 14, 846, 672];
const PROVINCES = chinaMap.provinces as MapProvince[];
const SOUTH_SEA = chinaMap.southSeaInset as {
  box: [number, number, number, number];
  landPath: string;
  dashPath: string;
};

function targetViewBoxForProvince(prov?: MapProvince): ViewBox {
  if (!prov) return FULL_VB;
  const [bx, by, bw, bh] = prov.bbox;
  // Minimum box size so small municipalities/SARs (Beijing, Shanghai, HK, Macau) zoom comfortably with context
  const minW = Math.max(bw * 1.32, 115);
  const minH = Math.max(bh * 1.32, 95);
  const aspect = FULL_W / FULL_H;
  let w = minW;
  let h = minH;
  if (w / h > aspect) h = w / aspect;
  else w = h * aspect;

  const cx = bx + bw / 2;
  const cy = by + bh / 2;
  let x = cx - w / 2;
  let y = cy - h / 2;

  x = Math.max(-20, Math.min(FULL_W - w + 20, x));
  y = Math.max(-20, Math.min(FULL_H - h + 20, y));
  return [x, y, w, h];
}

export default function ChinaFootprintMap({
  entries,
  mode,
  selectedProvince,
  recentlyLitName,
  onSelectProvince,
  onSelectCity,
  onQuickToggleCity,
}: {
  entries: FootprintEntry[];
  mode: 'visited' | 'want';
  selectedProvince: string | null;
  recentlyLitName?: string | null;
  onSelectProvince: (province: string | null) => void;
  onSelectCity: (entry: FootprintEntry) => void;
  onQuickToggleCity: (cityName: string, province: string) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hoveredProv, setHoveredProv] = useState<string | null>(null);
  const [hoveredPin, setHoveredPin] = useState<{
    name: string;
    province: string;
    detail?: string;
  } | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);

  const selectedProvinceObj = useMemo(
    () => (selectedProvince ? PROVINCES.find((p) => p.shortName === selectedProvince) : undefined),
    [selectedProvince],
  );

  // Smooth SVG viewBox animation between full China view and selected province
  const [vb, setVb] = useState<ViewBox>(FULL_VB);
  const vbRef = useRef<ViewBox>(FULL_VB);

  useEffect(() => {
    const target = targetViewBoxForProvince(selectedProvinceObj);
    if (!motionAllowed()) {
      vbRef.current = target;
      setVb(target);
      return;
    }
    const start = vbRef.current;
    if (start.every((v, i) => Math.abs(v - target[i]) < 0.4)) return;

    let frame = 0;
    const duration = 420;
    const t0 = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / duration);
      // Cubic ease-out
      const ease = 1 - Math.pow(1 - p, 3);
      const next: ViewBox = [
        start[0] + (target[0] - start[0]) * ease,
        start[1] + (target[1] - start[1]) * ease,
        start[2] + (target[2] - start[2]) * ease,
        start[3] + (target[3] - start[3]) * ease,
      ];
      vbRef.current = next;
      setVb(next);
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [selectedProvinceObj]);

  // Group visited & want domestic entries by province
  const { visitedByProv, wantByProv, activePins, provinceRankIndex } = useMemo(() => {
    const vMap = new Map<string, FootprintEntry[]>();
    const wMap = new Map<string, FootprintEntry[]>();
    for (const e of entries) {
      if (e.province === '海外') continue;
      if (e.status === 'visited') {
        const list = vMap.get(e.province) || [];
        list.push(e);
        vMap.set(e.province, list);
      } else if (e.status === 'want') {
        const list = wMap.get(e.province) || [];
        list.push(e);
        wMap.set(e.province, list);
      }
    }

    const pins: Array<{
      entry: FootprintEntry;
      x: number;
      y: number;
    }> = [];
    for (const e of entries) {
      if (e.province === '海外') continue;
      if (e.status !== mode) continue;
      if (typeof e.lng !== 'number' || typeof e.lat !== 'number') continue;
      const [x, y] = projectChinaCoord(e.lng, e.lat);
      pins.push({ entry: e, x, y });
    }

    // Order visited provinces roughly west-to-east for a poetic staggered entrance light-up
    const litProvs = PROVINCES.filter((p) => (vMap.get(p.shortName)?.length || 0) > 0)
      .sort((a, b) => a.cx - b.cx);
    const rank = new Map<string, number>();
    litProvs.forEach((p, i) => rank.set(p.shortName, i));

    return { visitedByProv: vMap, wantByProv: wMap, activePins: pins, provinceRankIndex: rank };
  }, [entries, mode]);

  // When zoomed into a province, also display subtle clickable anchors for all unvisited cities
  const unvisitedZoomAnchors = useMemo(() => {
    if (!selectedProvince) return [];
    const list = CHINA_PROVINCE_CITIES[selectedProvince] || [];
    const activeNames = new Set(
      entries
        .filter((e) => e.province === selectedProvince && e.status === mode)
        .map((e) => e.name),
    );
    return list
      .filter((c) => typeof c.lng === 'number' && typeof c.lat === 'number' && !activeNames.has(c.name))
      .map((c) => {
        const [x, y] = projectChinaCoord(c.lng!, c.lat!);
        return { name: c.name, province: selectedProvince, x, y };
      });
  }, [selectedProvince, entries, mode]);

  // Scale factor so pins, strokes, and labels stay crisp on screen at any zoom level
  const k = vb[2] / FULL_W;
  const isZoomed = Boolean(selectedProvince);

  // Keep every point clickable. Reserve label space for saved places first.
  const visibleLabels = useMemo(() => {
    const labels = new Map<string, { x: number; y: number }>();
    if (!selectedProvince) return labels;
    const scale = targetViewBoxForProvince(selectedProvinceObj)[2] / FULL_W;
    const pins = activePins.filter(p => p.entry.province === selectedProvince)
      .map(({ entry, x, y }) => ({ name: entry.name, x, y }));
    const points = [...pins, ...unvisitedZoomAnchors];
    const occupied = points.map(({ x, y }) => ({ x: x / scale, y: y / scale, w: 6, h: 6 }));
    for (const {name,x,y} of points) {
      const w = name.length * 7 + 1;
      // Try either side, then above and below before falling back to the hover tooltip.
      for (const [dx,dy] of [[w+8,0],[-w-8,0],[0,-16],[0,16]]) {
        const cx = x / scale + dx, cy = y / scale + dy;
        if (occupied.some(b => Math.abs(b.y-cy) < b.h+9 && Math.abs(b.x-cx) < b.w+w)) continue;
        occupied.push({x:cx, y:cy, w, h:9});
        labels.set(name, {x:dx, y:dy+4.5});
        break;
      }
    }
    return labels;
  }, [selectedProvince, selectedProvinceObj, activePins, unvisitedZoomAnchors]);

  function updateMousePos(e: React.MouseEvent) {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    setTooltipPos({
      x: Math.max(12, Math.min(rect.width - 196, e.clientX - rect.left + 14)),
      y: Math.max(12, Math.min(rect.height - 84, e.clientY - rect.top - 12)),
    });
  }

  const hoveredProvObj = hoveredProv ? PROVINCES.find((p) => p.shortName === hoveredProv) : undefined;
  const hoveredProvVisited = hoveredProv ? visitedByProv.get(hoveredProv) || [] : [];
  const hoveredProvWant = hoveredProv ? wantByProv.get(hoveredProv) || [] : [];

  const [ssx, ssy, ssw, ssh] = SOUTH_SEA.box;

  return (
    <div
      ref={wrapRef}
      className={`fp-map-canvas ${isZoomed ? 'is-zoomed' : ''}`}
      onMouseMove={updateMousePos}
      onMouseLeave={() => {
        setHoveredProv(null);
        setHoveredPin(null);
        setTooltipPos(null);
      }}
    >
      {/* Top-left floating bar when zoomed into a province */}
      {isZoomed && selectedProvinceObj && (
        <div className="fp-map-zoom-bar">
          <button
            type="button"
            className="fp-map-back-btn"
            onClick={() => {
              setHoveredProv(null);
              setHoveredPin(null);
              onSelectProvince(null);
            }}
          >
            <ArrowLeft size={14} /> 返回全国视图
          </button>
          <span className="fp-map-zoom-title">
            {selectedProvinceObj.shortName}
            <small>
              {(visitedByProv.get(selectedProvinceObj.shortName)?.length || 0)} 座去过
            </small>
          </span>
        </div>
      )}

      <svg
        className="fp-map-svg"
        viewBox={`${vb[0].toFixed(2)} ${vb[1].toFixed(2)} ${vb[2].toFixed(2)} ${vb[3].toFixed(2)}`}
        role="img"
        aria-label="中国旅行足迹地图"
      >
        <defs>
          <clipPath id="fp-south-sea-clip">
            <rect x={ssx} y={ssy} width={ssw} height={ssh} rx={6} ry={6} />
          </clipPath>
          <filter id="fp-pin-shadow" x="-60%" y="-60%" width="220%" height="220%">
            <feDropShadow dx="0" dy="1" stdDeviation="1.4" floodColor="#514A42" floodOpacity="0.22" />
          </filter>
        </defs>

        {/* Subtle click-outside backdrop to return to national view */}
        {isZoomed && (
          <rect
            x={-200}
            y={-200}
            width={FULL_W + 400}
            height={FULL_H + 400}
            fill="transparent"
            onClick={() => onSelectProvince(null)}
          />
        )}

        {/* Province polygons */}
        <g className="fp-provinces-layer">
          {PROVINCES.map((prov) => {
            const vCount = visitedByProv.get(prov.shortName)?.length || 0;
            const wCount = wantByProv.get(prov.shortName)?.length || 0;
            const isSelected = selectedProvince === prov.shortName;
            const isDimmed = isZoomed && !isSelected;

            let toneClass = 'fp-prov-unvisited';
            if (mode === 'visited') {
              if (vCount >= 3) toneClass = 'fp-prov-deep';
              else if (vCount >= 1) toneClass = 'fp-prov-visited';
            } else {
              if (wCount >= 1) toneClass = 'fp-prov-want';
              else if (vCount >= 1) toneClass = 'fp-prov-visited-muted';
            }

            const delayMs = provinceRankIndex.has(prov.shortName)
              ? Math.min(720, (provinceRankIndex.get(prov.shortName) || 0) * 55)
              : 0;

            return (
              <path
                key={prov.code}
                d={prov.path}
                className={`fp-province ${toneClass} ${isSelected ? 'is-selected' : ''} ${isDimmed ? 'is-dimmed' : ''}`}
                style={{
                  strokeWidth: isSelected ? 1.5 * k : 0.9 * k,
                  animationDelay: `${delayMs}ms`,
                }}
                onMouseEnter={() => {
                  setHoveredProv(prov.shortName);
                  setHoveredPin(null);
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectProvince(isSelected ? null : prov.shortName);
                }}
              />
            );
          })}
        </g>

        {/* Unvisited city anchors inside zoomed province (clickable to light up right on map) */}
        {isZoomed && unvisitedZoomAnchors.length > 0 && (
          <g className="fp-anchors-layer">
            {unvisitedZoomAnchors.map((city) => (
              <g
                key={`anchor-${city.name}`}
                className="fp-city-anchor"
                transform={`translate(${city.x.toFixed(1)}, ${city.y.toFixed(1)})`}
                onMouseEnter={() =>
                  setHoveredPin({
                    name: city.name,
                    province: city.province,
                    detail: '点击点亮这座城市',
                  })
                }
                onMouseLeave={() => setHoveredPin(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  onQuickToggleCity(city.name, city.province);
                }}
              >
                <circle r={8 * k} fill="transparent" />
                <circle
                  r={3.1 * k}
                  className="fp-anchor-dot"
                  strokeWidth={1.1 * k}
                />
                {visibleLabels.has(city.name) && <text
                  textAnchor="middle"
                  x={visibleLabels.get(city.name)!.x * k}
                  y={visibleLabels.get(city.name)!.y * k}
                  className="fp-anchor-label"
                  fontSize={13.5 * k}
                  strokeWidth={2.6 * k}
                >
                  {city.name}
                </text>}
              </g>
            ))}
          </g>
        )}

        {/* Active visited / want city coordinate pins */}
        <g className="fp-pins-layer">
          {activePins.map(({ entry, x, y }) => {
            const belongsToSelected = !isZoomed || entry.province === selectedProvince;
            const isRecent = Boolean(recentlyLitName && recentlyLitName === entry.name);
            const isWant = mode === 'want';
            const pinR = (isZoomed ? 4.8 : 4.1) * k;

            return (
              <g
                key={entry.id}
                className={`fp-city-pin ${isWant ? 'is-want' : 'is-visited'} ${!belongsToSelected ? 'is-dimmed' : ''}`}
                transform={`translate(${x.toFixed(1)}, ${y.toFixed(1)})`}
                onMouseEnter={() =>
                  setHoveredPin({
                    name: entry.name,
                    province: entry.province,
                    detail: [
                      entry.visitTime,
                      entry.spots.length ? `${entry.spots.length} 处地点` : '',
                      entry.revisit ? '愿意重游' : '',
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  })
                }
                onMouseLeave={() => setHoveredPin(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectCity(entry);
                }}
              >
                {/* Hit area */}
                <circle r={9 * k} fill="transparent" />

                {/* Subtle ripple animation when newly lit */}
                {isRecent && (
                  <circle
                    key={`ripple-${entry.id}-${entry.updatedAt}`}
                    r={pinR}
                    className="fp-pin-ripple"
                    strokeWidth={1.6 * k}
                  />
                )}

                {/* Ivory ring + sage green core */}
                <circle
                  r={pinR + 1.5 * k}
                  fill="#FAF8F3"
                  opacity={belongsToSelected ? 0.94 : 0.4}
                />
                <circle
                  r={pinR}
                  className="fp-pin-core"
                  filter={belongsToSelected ? 'url(#fp-pin-shadow)' : undefined}
                  strokeWidth={isWant ? 1.8 * k : 0}
                />

                {/* Reveal crisp city names ONLY when zoomed into a province so national view stays clean & museum-like */}
                {isZoomed && belongsToSelected && visibleLabels.has(entry.name) && (
                  <text
                    textAnchor="middle"
                  x={visibleLabels.get(entry.name)!.x * k}
                    y={visibleLabels.get(entry.name)!.y * k}
                    className="fp-pin-label"
                    fontSize={14 * k}
                    strokeWidth={3.2 * k}
                  >
                    {entry.name}
                  </text>
                )}
              </g>
            );
          })}
        </g>

        {/* Standard South China Sea Inset (shown gracefully on national view) */}
        <g
          className={`fp-south-sea ${isZoomed ? 'is-hidden' : ''}`}
          aria-label="南海诸岛附图"
        >
          <rect
            x={ssx}
            y={ssy}
            width={ssw}
            height={ssh}
            rx={6}
            ry={6}
            className="fp-south-sea-frame"
          />
          <g clipPath="url(#fp-south-sea-clip)">
            <path d={SOUTH_SEA.landPath} className="fp-south-sea-land" />
            <path d={SOUTH_SEA.dashPath} className="fp-south-sea-dash" />
          </g>
          <text x={ssx + ssw - 8} y={ssy + ssh - 8} textAnchor="end" className="fp-south-sea-label">
            南海诸岛
          </text>
        </g>
      </svg>

      {/* Quiet bottom-left editorial legend */}
      <div className="fp-map-legend" aria-hidden="true">
        {mode === 'visited' ? (
          <>
            <span><i className="fp-swatch is-unvisited" />未到访</span>
            <span><i className="fp-swatch is-visited" />已到访</span>
            <span><i className="fp-swatch is-deep" />深度探索 (3+)</span>
            <span><i className="fp-swatch is-pin" />城市足迹</span>
          </>
        ) : (
          <>
            <span><i className="fp-swatch is-want" />心愿省份</span>
            <span><i className="fp-swatch is-pin-want" />想去城市</span>
          </>
        )}
      </div>

      {/* Subtle hint on national view when empty */}
      {!isZoomed && activePins.length === 0 && (
        <div className="fp-map-empty-hint">
          <Sparkles size={13} /> 点击任意省份，开始点亮走过的城市
        </div>
      )}

      {/* Floating ivory hover card */}
      {tooltipPos && (hoveredPin || hoveredProvObj) && (
        <div
          className="fp-map-tooltip"
          style={{ left: `${tooltipPos.x}px`, top: `${tooltipPos.y}px` }}
          role="status"
        >
          {hoveredPin ? (
            <>
              <strong>{hoveredPin.name}</strong>
              <span className="fp-tip-sub">{hoveredPin.province}</span>
              {hoveredPin.detail && <p>{hoveredPin.detail}</p>}
            </>
          ) : hoveredProvObj ? (
            <>
              <strong>{hoveredProvObj.shortName}</strong>
              {mode === 'visited' ? (
                hoveredProvVisited.length > 0 ? (
                  <>
                    <span className="fp-tip-sub">{hoveredProvVisited.length} 座城市</span>
                    <p>
                      {hoveredProvVisited
                        .slice(0, 6)
                        .map((e) => e.name)
                        .join(' · ')}
                      {hoveredProvVisited.length > 6 ? ' …' : ''}
                    </p>
                  </>
                ) : (
                  <p>点击展开城市列表</p>
                )
              ) : hoveredProvWant.length > 0 ? (
                <>
                  <span className="fp-tip-sub">{hoveredProvWant.length} 座想去</span>
                  <p>
                    {hoveredProvWant
                      .slice(0, 6)
                      .map((e) => e.name)
                      .join(' · ')}
                  </p>
                </>
              ) : (
                <p>点击查看省份</p>
              )}
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
