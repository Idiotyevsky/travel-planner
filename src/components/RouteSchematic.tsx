import { useMemo } from 'react';
import { LoaderCircle, Sparkles } from 'lucide-react';
import type { ActivityTransportMode, DayRouteGuide, Direction } from '../core/types';
import type { RouteStop } from '../core/route-map';
import { extractDirectionSteps, formatDistance, layoutSchematicNodes } from '../core/route-guide';
import { isScheduledTransport, transportModeLabels } from '../core/transport-mode';

export type SchematicLeg = {
  id: string;
  from: RouteStop;
  to: RouteStop;
  mode: ActivityTransportMode;
  same: boolean;
  record?: Direction;
};

// Warm Sunlit Mediterranean Coastal Palette (Aegean Azure + Terracotta + Olive)
const MODE_COLOR: Record<string, string> = {
  transit: '#1F6091',
  walking: '#557A58',
  driving: '#2E6B8A',
  shuttle: '#2E6B8A',
  special_bus: '#2E6B8A',
  rail: '#C96A44',
  air: '#C96A44',
  coach: '#C96A44',
  ferry: '#1F6091',
};

function compactLegPill(leg: SchematicLeg): string {
  if (leg.same) return '同址';
  if (isScheduledTransport(leg.mode)) return transportModeLabels[leg.mode] || '高铁';
  const steps = extractDirectionSteps(leg.record);
  const transitLines = steps
    .filter(step => step.kind === 'subway' || step.kind === 'bus' || step.kind === 'rail')
    .map(step => step.label.replace(/^(?:轨道交通|地铁)/, ''))
    .slice(0, 2);
  const mins = leg.record?.duration != null ? `${Math.max(1, Math.round(leg.record.duration / 60))}分` : '';
  if (transitLines.length) {
    const lineText = transitLines.join('→') + (steps.filter(s => s.kind === 'subway' || s.kind === 'bus').length > 2 ? '…' : '');
    return [lineText, mins].filter(Boolean).join(' · ');
  }
  const modeLabel = leg.mode === 'walking' ? '步行' : leg.mode === 'driving' ? '驾车' : '公交';
  return [modeLabel, mins || (leg.record?.distance != null ? formatDistance(leg.record.distance) : '')].filter(Boolean).join(' · ');
}

export default function RouteSchematic({
  stops,
  legs,
  guide,
  selected,
  onSelect,
  onSynthesize,
  synthesizing,
  canSynthesize,
}: {
  stops: RouteStop[];
  legs: SchematicLeg[];
  guide: DayRouteGuide;
  selected?: string;
  onSelect?: (key: string) => void;
  onSynthesize?: () => void;
  synthesizing?: boolean;
  canSynthesize?: boolean;
}) {
  // Taller balanced proportions for full-height calm map canvas
  const width = 760;
  const height = 520;

  const nodes = useMemo(() => {
    const rawStops = stops.map((stop, index) => ({
      key: `${stop.key}-${index}`,
      order: index + 1,
      name: stop.name,
      category: stop.category,
      timeRange: '',
      place: stop.place,
    }));
    return layoutSchematicNodes(rawStops, width, height);
  }, [stops]);

  const stopGuideMap = useMemo(() => new Map((guide.stops || []).map(stop => [stop.order, stop])), [guide.stops]);

  const arcs = useMemo(() => {
    return legs.map((leg, index) => {
      const fromNode = nodes[index];
      const toNode = nodes[index + 1];
      if (!fromNode || !toNode || leg.same) return null;
      const dx = toNode.x - fromNode.x;
      const dy = toNode.y - fromNode.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const bend = Math.min(56, Math.max(22, dist * 0.16)) * (index % 2 === 0 ? -1 : 1);
      const nx = -dy / dist;
      const ny = dx / dist;
      const cx = (fromNode.x + toNode.x) / 2 + nx * bend;
      const cy = (fromNode.y + toNode.y) / 2 + ny * bend;
      const mx = 0.25 * fromNode.x + 0.5 * cx + 0.25 * toNode.x;
      const my = 0.25 * fromNode.y + 0.5 * cy + 0.25 * toNode.y;
      const color = MODE_COLOR[leg.mode] || '#1F6091';
      const dashed = isScheduledTransport(leg.mode) || leg.mode === 'walking' || !leg.record || leg.record.status === 'error';
      const aiPill = guide.legs[index]?.pill?.trim();
      const fullPill = aiPill || compactLegPill(leg);
      const maxChars = Math.max(3, Math.min(12, Math.floor((dist - 72) / 12.5)));
      const pill = fullPill.length > maxChars ? fullPill.slice(0, maxChars - 1) + '…' : fullPill;
      const showPill = Boolean(pill) && dist >= 110 && !(pill.includes('待查') && nodes.length >= 5);
      return {
        leg,
        index,
        fromNode,
        toNode,
        path: `M ${fromNode.x.toFixed(1)} ${fromNode.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${toNode.x.toFixed(1)} ${toNode.y.toFixed(1)}`,
        mx,
        my,
        color,
        dashed,
        pill,
        showPill, fullPill,
      };
    }).filter((item): item is NonNullable<typeof item> => item !== null);
  }, [legs, nodes, guide.legs]);

  return (
    <div className="med-pure-schematic">
      <svg
        className="med-pure-svg"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`路线图：${guide.headline}`}
      >
        <defs>
          {Object.entries(MODE_COLOR).map(([mode, color]) => (
            <marker
              key={mode}
              id={`med-arrow-${mode}`}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="5.5"
              markerHeight="5.5"
              orient="auto-start-reverse"
            >
              <path d="M 1 2 L 8.5 5 L 1 8 z" fill={color} />
            </marker>
          ))}
        </defs>

        {arcs.map(arc => {
          const highlighted = selected && (arc.fromNode.key === selected || arc.toNode.key === selected);
          const pillWidth = Math.max(60, arc.pill.length * 12.5 + 22);
          const strokeColor = highlighted ? '#C96A44' : arc.color;
          return (
            <g key={arc.leg.id}>
              <path
                d={arc.path}
                fill="none"
                stroke="#F6F1E9"
                strokeWidth={highlighted ? 8.5 : 6.5}
                strokeLinecap="round"
              />
              <path
                d={arc.path}
                fill="none"
                stroke={strokeColor}
                strokeWidth={highlighted ? 2.8 : 2}
                strokeDasharray={arc.dashed ? '6 5' : undefined}
                strokeLinecap="round"
                markerEnd={`url(#med-arrow-${arc.leg.mode})`}
              />
              {arc.showPill && (
                <g transform={`translate(${arc.mx.toFixed(1)}, ${arc.my.toFixed(1)})`}>
                  <rect
                    x={-pillWidth / 2}
                    y="-13"
                    width={pillWidth}
                    height="26"
                    rx="12"
                    fill="#FFFFFF"
                    stroke={highlighted ? '#C96A44' : '#DFD7CB'}
                    strokeWidth="1"
                  />
                  <text
                    x="0"
                    y="4.3"
                    textAnchor="middle"
                    fontFamily="var(--font-ui)"
                    fontSize="12.5"
                    fontWeight="500"
                    fill={highlighted ? '#C96A44' : '#1F6091'}
                  >
                    <title>{arc.fullPill}</title>{arc.pill}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {nodes.map(node => {
          const isSelected = selected === node.key;
          const isStayOrHub = node.category === 'hotel' || node.category === 'transport';
          const labelY = node.labelSide === 'top' ? node.y - 26 : node.y + 38;
          const stopGuide = stopGuideMap.get(node.order);
          const displayLabel = stopGuide?.label || node.shortName;
          return (
            <g
              key={node.key}
              style={{ cursor: onSelect ? 'pointer' : 'default' }}
              onClick={() => onSelect?.(node.key)}
            >
              <title>{node.name}</title>
              {isSelected && <circle cx={node.x} cy={node.y} r="24" fill="rgba(201, 106, 68, 0.18)" />}
              <circle
                cx={node.x}
                cy={node.y}
                r="16"
                fill={isSelected ? '#C96A44' : isStayOrHub ? '#FFFFFF' : '#1F6091'}
                stroke={isSelected ? '#C96A44' : '#1F6091'}
                strokeWidth="2.2"
              />
              <text
                x={node.x}
                y={node.y + 4.5}
                textAnchor="middle"
                fontFamily="var(--font-num)"
                fontSize="14"
                fontWeight="600"
                fill={isSelected ? '#FFFFFF' : isStayOrHub ? '#1F6091' : '#FFFFFF'}
              >
                {node.order}
              </text>
              <text
                x={node.x}
                y={labelY}
                textAnchor="middle"
                fontFamily="var(--font-display)"
                fontSize="15.5"
                fontWeight="500"
                letterSpacing="0.03em"
                fill={isSelected ? '#C96A44' : '#1F2D3A'}
                stroke="#F6F1E9"
                strokeWidth="3.5"
                paintOrder="stroke"
              >
                {displayLabel}
              </text>
            </g>
          );
        })}
      </svg>

      <div className="med-map-caption">
        <span>{guide.headline}</span>
        {canSynthesize && onSynthesize && (
          <button
            type="button"
            className="text-button"
            disabled={synthesizing}
            onClick={onSynthesize}
          >
            {synthesizing ? <LoaderCircle size={13} className="spin" /> : <Sparkles size={13} />}
            {synthesizing ? '更新中…' : '优化图解'}
          </button>
        )}
      </div>
    </div>
  );
}
