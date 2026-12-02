import { useState } from 'react';

export type Slice = { label: string; value: number; color: string };

/** A donut with the total in the middle and a legend (label, count, %) beside it. */
export function Donut({ slices, centerLabel, size = 168 }: { slices: Slice[]; centerLabel: string; size?: number }) {
  const [hover, setHover] = useState<string | null>(null);
  const total = slices.reduce((a, s) => a + s.value, 0);
  const r = size / 2 - 6;
  const inner = r * 0.62;
  const c = size / 2;
  const shown = slices.filter((s) => s.value > 0);
  // Gap between slices in radians (none for a single full ring).
  const gap = shown.length > 1 ? 0.025 : 0;
  let angle = -Math.PI / 2;
  const arcs = shown.map((s) => {
    const sweep = (s.value / total) * Math.PI * 2;
    const a0 = angle + gap / 2;
    const a1 = angle + sweep - gap / 2;
    angle += sweep;
    return { s, a0, a1 };
  });
  const point = (rad: number, a: number) => `${c + rad * Math.cos(a)},${c + rad * Math.sin(a)}`;
  const path = (a0: number, a1: number, rr: number) => {
    if (a1 - a0 >= Math.PI * 2 - 1e-6) {
      // Full ring: two half arcs.
      const m = a0 + Math.PI;
      return `M${point(rr, a0)}A${rr},${rr} 0 1 1 ${point(rr, m)}A${rr},${rr} 0 1 1 ${point(rr, a0)}M${point(inner, a0)}A${inner},${inner} 0 1 0 ${point(inner, m)}A${inner},${inner} 0 1 0 ${point(inner, a0)}Z`;
    }
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `M${point(rr, a0)}A${rr},${rr} 0 ${large} 1 ${point(rr, a1)}L${point(inner, a1)}A${inner},${inner} 0 ${large} 0 ${point(inner, a0)}Z`;
  };
  const focus = slices.find((s) => s.label === hover);
  return (
    <div className="donut">
      <svg width={size} height={size} role="img" aria-label={`${centerLabel}: ${slices.map((s) => `${s.label} ${s.value}`).join(', ')}`}>
        {total === 0 && <circle cx={c} cy={c} r={(r + inner) / 2} fill="none" stroke="var(--border)" strokeWidth={r - inner} />}
        {arcs.map(({ s, a0, a1 }) => (
          <path
            key={s.label}
            d={path(a0, a1, s.label === hover ? r + 4 : r)}
            fill={s.color}
            fillRule="evenodd"
            opacity={hover == null || hover === s.label ? 1 : 0.5}
            onPointerEnter={() => setHover(s.label)}
            onPointerLeave={() => setHover(null)}
          />
        ))}
        <text className="donut-total" x={c} y={c - 4} textAnchor="middle" dominantBaseline="middle">
          {focus ? focus.value : total}
        </text>
        <text className="axis" x={c} y={c + 16} textAnchor="middle" dominantBaseline="middle">
          {focus ? focus.label : centerLabel}
        </text>
      </svg>
      <ul className="donut-legend">
        {slices.map((s) => (
          <li key={s.label} onPointerEnter={() => setHover(s.label)} onPointerLeave={() => setHover(null)} className={hover === s.label ? 'active' : ''}>
            <i style={{ background: s.color }} />
            <span>{s.label}</span>
            <b>{s.value}</b>
            <span className="muted">{total > 0 ? `${Math.round((s.value / total) * 100)}%` : '–'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
