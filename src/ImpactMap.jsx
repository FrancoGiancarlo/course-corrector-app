import { useId, useMemo } from 'react';
import { createImpactPattern, IMPACT_COLORS, IMPACT_GRID, LEGACY_IMPACT_GRID } from './impactPixels';

const facePath = 'M57 74 C109 39 182 26 282 21 C384 16 449 32 479 78 C501 112 502 174 469 209 C431 246 335 259 239 255 C145 251 79 235 47 203 C17 172 19 109 57 74Z';

export function ImpactMap({ shot, caption }) {
  // The live map and historical snapshots each own their SVG resources.
  const id = useId();
  const pattern = useMemo(() => shot ? shot.impactPattern ?? createImpactPattern(shot) : null, [shot]);
  // Saved coarse snapshots keep their original dimensions and impact location.
  const { left, top, columns, cellWidth, cellHeight } = pattern?.grid ??
    (pattern?.version === 1 ? LEGACY_IMPACT_GRID : IMPACT_GRID);
  const gap = cellWidth / 23;
  return (
    <div className="impact-visual">
      <div className="map-grid" aria-hidden="true" />
      <span className="map-direction map-heel">HEEL</span>
      <span className="map-direction map-toe">TOE</span>
      <div className="club-face-wrap">
        <svg className="club-face" viewBox="0 0 520 280" role="img"
          aria-label={shot ? `Shot ${shot.index} impact snapshot: ${shot.side}, ${shot.bias}` : 'Club face awaiting a strike'}>
          <defs>
            <linearGradient id={`${id}-metal`} x1="0" y1="0" x2="0.2" y2="1">
              <stop offset="0" stopColor="#71828b" /><stop offset="0.12" stopColor="#354b59" />
              <stop offset="0.6" stopColor="#243743" /><stop offset="1" stopColor="#13232e" />
            </linearGradient>
            <linearGradient id={`${id}-rim`} x1="0" y1="0" x2="0.8" y2="1">
              <stop offset="0" stopColor="#a1b3bb" /><stop offset="0.5" stopColor="#5c7482" /><stop offset="1" stopColor="#263e4c" />
            </linearGradient>
            <clipPath id={`${id}-clip`}><path d={facePath} /></clipPath>
          </defs>
          <path d="M30 135 7 92 Q1 80 12 75 L24 70 Q34 66 39 77 L58 116Z" fill="#263b48" stroke="#637d8c" strokeWidth="2" />
          <path d={facePath} fill={`url(#${id}-metal)`} stroke={`url(#${id}-rim)`} strokeWidth="5" />
          <g clipPath={`url(#${id}-clip)`}>
            {[65, 90, 115, 140, 165, 190, 215, 240].map(y => <path key={y} d={`M48 ${y} Q260 ${y - 13} 478 ${y - 7}`} fill="none" stroke="#a1b7c1" strokeOpacity="0.23" strokeWidth="1.5" />)}
            <g className="impact-zones" fill="none" stroke="#91bac8" strokeOpacity="0.3" strokeWidth="1.2" strokeDasharray="3 3">
              {[1, 2, 3, 4].map(column => <path key={column} d={`M${left + column * cellWidth * columns / 5} 20V260`} />)}
              <path d="M30 140H490" />
            </g>
            <ellipse cx="260" cy="140" rx="48" ry="44" fill="#b7ebcd08" stroke="#b7ebcd88" />
            <path d="M252 140h16m-8-8v16" stroke="#b7ebcd" strokeWidth="1.5" />
            {shot && <g className="impact-point" data-x={shot.x} data-y={shot.y} shapeRendering="crispEdges">
              <title>{`Shot ${shot.index}: ${shot.side}, ${shot.bias}`}</title>
              {pattern.cells.map(cell => <rect key={`${cell.column}-${cell.row}`} className="impact-pixel"
                x={left + cell.column * cellWidth} y={top + cell.row * cellHeight}
                width={cellWidth - gap} height={cellHeight - gap}
                fill={IMPACT_COLORS[cell.level]} fillOpacity="0.92" />)}
            </g>}
          </g>
        </svg>
      </div>
      <div className="map-caption">{caption ?? (shot ? `Shot ${shot.index} · ${shot.side}` : 'Waiting for swing')}</div>
      <div className="legend-row"><span>Lower</span><div className="legend-bar legend-bar--response" /><span>Higher</span></div>
    </div>
  );
}
