import { useState, type ReactNode } from 'react';

import { Legend, shortNumber, ticksUpTo, Tooltip, useSize } from './common';

export type Series = { label: string; color: string };
export type Bin = { label: string; values: number[] };

const PAD = { left: 40, right: 8, top: 10, bottom: 34 };

/**
 * Vertical bars over categories (histogram bins or time buckets), stacked by series. Only every
 * `labelEvery`-th category is labelled on the axis; hovering a bar shows all its values.
 */
export function Histogram({
  bins,
  series,
  height = 220,
  labelEvery = 1,
  tooltip,
  ariaLabel,
}: {
  bins: Bin[];
  series: Series[];
  height?: number;
  labelEvery?: number;
  tooltip?: (bin: Bin, index: number) => ReactNode;
  ariaLabel: string;
}) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const plotW = Math.max(1, width - PAD.left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;
  const max = Math.max(0, ...bins.map((b) => b.values.reduce((a, v) => a + v, 0)));
  const { ticks, top } = ticksUpTo(Math.max(max, 1));
  const slot = bins.length ? plotW / bins.length : plotW;
  // 2 px gap between bars (less when there are very many).
  const gap = slot > 6 ? 2 : 0;
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;

  return (
    <div className="chart" ref={ref} style={{ height: height + (series.length > 1 ? 24 : 0) }}>
      {series.length > 1 && <Legend items={series} />}
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={ariaLabel} onPointerLeave={() => setHover(null)}>
          {ticks.map((v) => (
            <g key={v}>
              <line className="grid" x1={PAD.left} x2={PAD.left + plotW} y1={y(v)} y2={y(v)} />
              <text className="axis" x={PAD.left - 6} y={y(v)} textAnchor="end" dominantBaseline="middle">
                {shortNumber(v)}
              </text>
            </g>
          ))}
          {bins.map((b, i) => {
            const x = PAD.left + i * slot + gap / 2;
            const w = Math.max(1, slot - gap);
            let acc = 0;
            return (
              <g key={i} onPointerEnter={() => setHover(i)}>
                <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={plotH} fill={hover === i ? 'rgba(4,56,112,0.06)' : 'transparent'} />
                {b.values.map((v, s) => {
                  if (v <= 0) return null;
                  const y0 = y(acc);
                  acc += v;
                  const y1 = y(acc);
                  // 1 px surface gap between stacked segments.
                  const h = Math.max(1, y0 - y1 - (acc > v ? 1 : 0));
                  return <rect key={s} x={x} y={y1} width={w} height={h} rx={Math.min(3, w / 3)} fill={series[s].color} />;
                })}
                {i % labelEvery === 0 && (
                  <text className="axis" x={x + w / 2} y={PAD.top + plotH + 14} textAnchor="middle">
                    {b.label}
                  </text>
                )}
              </g>
            );
          })}
          <line className="baseline" x1={PAD.left} x2={PAD.left + plotW} y1={y(0)} y2={y(0)} />
        </svg>
      )}
      {hover != null && bins[hover] && (
        <Tooltip x={PAD.left + (hover + 0.5) * slot} y={(series.length > 1 ? 24 : 0) + Math.max(8, y(bins[hover].values.reduce((a, v) => a + v, 0)) - 6)} width={width}>
          {tooltip ? (
            tooltip(bins[hover], hover)
          ) : (
            <>
              <b>{bins[hover].label}</b>
              {series.map((s, k) => (
                <div key={s.label}>
                  {s.label}: {bins[hover].values[k].toLocaleString()}
                </div>
              ))}
            </>
          )}
        </Tooltip>
      )}
    </div>
  );
}
