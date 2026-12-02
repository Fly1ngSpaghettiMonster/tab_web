import { useState } from 'react';

import { Tooltip, useSize } from './common';

type Bar = { label: string; value: number; color?: string; detail?: string; valueLabel: string };

/** Horizontal bars, one per row, with the category on the left and the value at the bar's end. */
export function BarChart({ bars, color, ariaLabel }: { bars: Bar[]; color: string; ariaLabel: string }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const ROW = 30;
  const LABEL_W = 64;
  const VALUE_W = 92;
  const height = bars.length * ROW + 4;
  const plotW = Math.max(1, width - LABEL_W - VALUE_W);
  const max = Math.max(...bars.map((b) => b.value), 0);
  return (
    <div className="chart" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={ariaLabel}>
          {bars.map((b, i) => {
            const w = max > 0 ? Math.max(b.value > 0 ? 2 : 0, (b.value / max) * plotW) : 0;
            const y = i * ROW + 4;
            return (
              <g key={b.label} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
                <rect x={0} y={y - 2} width={width} height={ROW} fill="transparent" />
                <text className="axis" x={LABEL_W - 8} y={y + 11} textAnchor="end" dominantBaseline="middle">
                  {b.label}
                </text>
                <rect className="chart-track" x={LABEL_W} y={y + 2} width={plotW} height={18} rx={4} />
                <rect x={LABEL_W} y={y + 2} width={w} height={18} rx={4} fill={b.color ?? color} opacity={hover == null || hover === i ? 1 : 0.55} />
                <text className="value" x={LABEL_W + plotW + 8} y={y + 11} dominantBaseline="middle">
                  {b.valueLabel}
                </text>
              </g>
            );
          })}
        </svg>
      )}
      {hover != null && bars[hover].detail && (
        <Tooltip x={LABEL_W + plotW / 2} y={hover * ROW - 6} width={width}>
          {bars[hover].detail}
        </Tooltip>
      )}
    </div>
  );
}
