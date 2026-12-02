import { useState, type ReactNode } from 'react';

import { shortNumber, ticksUpTo, Tooltip, useSize } from './common';

export type Dot = { id: string; x: number; y: number; size: number; tooltip: ReactNode };

const PAD = { left: 44, right: 14, top: 12, bottom: 36 };

/**
 * Dots on two linear axes; dot area grows with `size` (2..1 range scaled to 4..12 px radius).
 * `slope`: a dashed reference line y = slope · x through the origin.
 */
export function Scatter({
  dots,
  xLabel,
  yLabel,
  slope,
  slopeLabel,
  color,
  height = 260,
  onClick,
  ariaLabel,
}: {
  dots: Dot[];
  xLabel: string;
  yLabel: string;
  slope: number | null;
  slopeLabel?: string;
  color: string;
  height?: number;
  onClick?: (id: string) => void;
  ariaLabel: string;
}) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<string | null>(null);
  const plotW = Math.max(1, width - PAD.left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;
  const xs = ticksUpTo(Math.max(...dots.map((d) => d.x), 1));
  const ys = ticksUpTo(Math.max(...dots.map((d) => d.y), 1));
  const sx = (v: number) => PAD.left + (v / xs.top) * plotW;
  const sy = (v: number) => PAD.top + plotH - (v / ys.top) * plotH;
  const maxSize = Math.max(...dots.map((d) => d.size), 1e-9);
  const radius = (s: number) => 4 + 8 * Math.sqrt(Math.max(0, s) / maxSize);

  // Reference line clipped to the plot.
  let line: { x2: number; y2: number } | null = null;
  if (slope != null && slope > 0) {
    const xEnd = Math.min(xs.top, ys.top / slope);
    line = { x2: sx(xEnd), y2: sy(xEnd * slope) };
  }
  const hovered = dots.find((d) => d.id === hover);

  return (
    <div className="chart" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={ariaLabel}>
          {ys.ticks.map((v) => (
            <g key={`y${v}`}>
              <line className="grid" x1={PAD.left} x2={PAD.left + plotW} y1={sy(v)} y2={sy(v)} />
              <text className="axis" x={PAD.left - 6} y={sy(v)} textAnchor="end" dominantBaseline="middle">
                {shortNumber(v)}
              </text>
            </g>
          ))}
          {xs.ticks.map((v) => (
            <text key={`x${v}`} className="axis" x={sx(v)} y={PAD.top + plotH + 14} textAnchor="middle">
              {shortNumber(v)}
            </text>
          ))}
          <text className="axis" x={PAD.left + plotW} y={height - 4} textAnchor="end">
            {xLabel}
          </text>
          <text className="axis" textAnchor="middle" dominantBaseline="hanging" transform={`translate(2 ${PAD.top + plotH / 2}) rotate(-90)`}>
            {yLabel}
          </text>
          {line && (
            <g>
              <line className="refline" x1={sx(0)} y1={sy(0)} x2={line.x2} y2={line.y2} />
              {slopeLabel && (
                <text className="axis" x={line.x2 - 4} y={line.y2 + 12} textAnchor="end">
                  {slopeLabel}
                </text>
              )}
            </g>
          )}
          {dots.map((d) => (
            <circle
              key={d.id}
              className="dot"
              cx={sx(d.x)}
              cy={sy(d.y)}
              r={radius(d.size) + (d.id === hover ? 2 : 0)}
              fill={color}
              fillOpacity={hover == null || d.id === hover ? 0.8 : 0.35}
              onPointerEnter={() => setHover(d.id)}
              onPointerLeave={() => setHover(null)}
              onClick={() => onClick?.(d.id)}
              style={{ cursor: onClick ? 'pointer' : undefined }}
            />
          ))}
        </svg>
      )}
      {hovered && (
        <Tooltip x={sx(hovered.x)} y={Math.max(0, sy(hovered.y) - radius(hovered.size) - 64)} width={width}>
          {hovered.tooltip}
        </Tooltip>
      )}
    </div>
  );
}
