import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { VersionMark } from '../../components/VersionMark';
import { formatDuration, km, kmh } from '../../geo/stats';
import { colors } from '../../theme';
import { UnauthorizedError } from '../adminApi';
import type { JourneyInfo } from '../ConfirmDeleteDialog';
import { useDeleteJourney } from '../useDeleteJourney';
import { AnalyticsMap, tripLabel } from './AnalyticsMap';
import { fetchPipeline, fetchTrips, type LatencyStats, type PipelineData, type Range, type Trip } from './analyticsApi';
import { BarChart } from './charts/BarChart';
import { SERIES } from './charts/common';
import { Donut } from './charts/Donut';
import { Histogram } from './charts/Histogram';
import { Scatter } from './charts/Scatter';
import { LATENCY_LABELS, SPEED_BANDS, useAnalytics, type Summary, type TripCalc } from './useAnalytics';

type Preset = '7' | '30' | '60' | 'all' | 'custom';
type TypeFilter = 'all' | 'live' | 'uploaded';
type Tab = 'journeys' | 'pipeline';

const DAY_MS = 86_400_000;
const PRESETS: { id: Preset; label: string }[] = [
  { id: '7', label: '7 d' },
  { id: '30', label: '30 d' },
  { id: '60', label: '60 d' },
  { id: 'all', label: 'All' },
  { id: 'custom', label: 'Custom' },
];

const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const bucketFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const bucketDayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/** yyyy-mm-dd of a local date, for <input type="date">. */
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function rangeOf(preset: Preset, from: string, to: string): Range {
  if (preset === 'all') return { from: null, to: null };
  if (preset === 'custom') {
    const f = from ? new Date(`${from}T00:00:00`) : null;
    const t = to ? new Date(`${to}T00:00:00`) : null;
    if (t) t.setDate(t.getDate() + 1); // the whole end day
    return { from: f && !isNaN(+f) ? f : null, to: t && !isNaN(+t) ? t : null };
  }
  return { from: new Date(Date.now() - Number(preset) * DAY_MS), to: null };
}

/** Throughput bucket size for a range: 15 min up to 2 days, 1 h up to 14 days, otherwise 6 h. */
function bucketMinutesFor(range: Range, trips: Trip[] | null): number {
  let from = range.from?.getTime();
  if (from == null && trips?.length) from = Math.min(...trips.map((t) => Date.parse(t.session.createdAt)).filter(Number.isFinite));
  const to = range.to?.getTime() ?? Date.now();
  const days = from != null && Number.isFinite(from) ? (to - from) / DAY_MS : Infinity;
  if (days <= 2) return 15;
  if (days <= 14) return 60;
  return 360;
}

/** Latency in a short human unit; "–" when unknown. Negative when the phone's clock was ahead. */
function formatLatency(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '–';
  const sign = ms < 0 ? '−' : '';
  const a = Math.abs(ms);
  if (a < 1000) return `${sign}${Math.round(a)} ms`;
  if (a < 60_000) return `${sign}${(a / 1000).toFixed(a < 10_000 ? 1 : 0)} s`;
  if (a < 3_600_000) return `${sign}${(a / 60_000).toFixed(1)} min`;
  return `${sign}${(a / 3_600_000).toFixed(1)} h`;
}

const hours = (s: number) => (s >= 36_000 ? (s / 3600).toFixed(0) : (s / 3600).toFixed(1));
const pct = (v: number | null) => (v == null ? '–' : `${Math.round(v * 100)}%`);

type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; data: T };

/**
 * /admin#analytics: journey analytics and IoT pipeline health for a date range (replaces the
 * Grafana dashboard). All numbers are derived in the browser from the raw samples with the same
 * geo code as the app, except the pipeline aggregates, which the backend computes in SQL.
 */
export function AnalyticsPage({ adminKey, onUnauthorized }: { adminKey: string; onUnauthorized: () => void }) {
  const [preset, setPreset] = useState<Preset>('30');
  const [customFrom, setCustomFrom] = useState(() => isoDay(new Date(Date.now() - 30 * DAY_MS)));
  const [customTo, setCustomTo] = useState(() => isoDay(new Date()));
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [tab, setTab] = useState<Tab>('journeys');
  const [drawer, setDrawer] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [trips, setTrips] = useState<Load<Trip[]>>({ state: 'loading' });
  const [pipeline, setPipeline] = useState<Load<PipelineData>>({ state: 'loading' });
  // Bumped after a delete: the pipeline aggregates are refetched, the trips are just filtered.
  const [pipelineRev, setPipelineRev] = useState(0);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;

  const range = useMemo(() => rangeOf(preset, customFrom, customTo), [preset, customFrom, customTo]);
  const rangeKey = `${range.from?.toISOString() ?? ''}|${range.to?.toISOString() ?? ''}`;
  // The rolling presets are taken at the moment they are chosen; don't refetch on every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableRange = useMemo(() => range, [rangeKey]);

  const fail = useCallback((e: unknown): string => {
    if (e instanceof UnauthorizedError) unauthorizedRef.current();
    return e instanceof Error ? e.message : String(e);
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    setTrips({ state: 'loading' });
    fetchTrips(adminKey, stableRange, abort.signal).then(
      (data) => setTrips({ state: 'ok', data }),
      (e) => {
        if (!abort.signal.aborted) setTrips({ state: 'error', message: fail(e) });
      },
    );
    return () => abort.abort();
  }, [adminKey, stableRange, attempt, fail]);

  const tripData = trips.state === 'ok' ? trips.data : null;
  const bucketMinutes = bucketMinutesFor(stableRange, tripData);

  useEffect(() => {
    const abort = new AbortController();
    setPipeline({ state: 'loading' });
    fetchPipeline(adminKey, stableRange, bucketMinutes, abort.signal).then(
      (data) => setPipeline({ state: 'ok', data }),
      (e) => {
        if (!abort.signal.aborted) setPipeline({ state: 'error', message: fail(e) });
      },
    );
    return () => abort.abort();
  }, [adminKey, stableRange, bucketMinutes, attempt, pipelineRev, fail]);

  // Trips of the chosen type, newest first.
  const visible = useMemo(() => {
    const list = (tripData ?? []).filter((t) => typeFilter === 'all' || (typeFilter === 'uploaded') === t.uploaded);
    return list.slice().sort((a, b) => sortKey(b) - sortKey(a));
  }, [tripData, typeFilter]);
  const selected = useMemo(() => new Set(visible.filter((t) => !excluded.has(t.session.sessionId)).map((t) => t.session.sessionId)), [visible, excluded]);
  const { all, chosen, summary } = useAnalytics(tripData, selected);
  const calcById = useMemo(() => new Map(all.map((c) => [c.id, c])), [all]);

  // Right-click delete on a trip row or a route on the map: the trip is dropped from the loaded data,
  // so the map, KPIs and charts update without reloading all samples.
  const del = useDeleteJourney({
    adminKey,
    onUnauthorized: () => unauthorizedRef.current(),
    onDeleted: (id) => {
      setTrips((prev) => (prev.state === 'ok' ? { state: 'ok', data: prev.data.filter((t) => t.session.sessionId !== id) } : prev));
      setPipelineRev((r) => r + 1);
    },
  });
  const infoOf = (id: string): JourneyInfo | null => {
    const c = calcById.get(id);
    const t = c?.trip ?? tripData?.find((x) => x.session.sessionId === id);
    if (!t) return null;
    const s = t.session;
    const start = c?.startMs ?? Date.parse(s.firstSampleUtc ?? s.startedAtUtc);
    const end = s.lastSampleUtc ? Date.parse(s.lastSampleUtc) : null;
    return {
      sessionId: id,
      startMs: start,
      durationSeconds: c ? c.stats.durationSeconds : end != null ? (end - start) / 1000 : null,
      km: c ? km(c.stats.distanceMeters) : null,
      samples: t.samples.length || s.sampleCount,
    };
  };
  const tripMenu = (id: string, x: number, y: number) => {
    const info = infoOf(id);
    if (info) del.openMenuAt(x, y, info);
  };

  const openTrip = (id: string) => {
    window.location.hash = id;
  };
  const toggle = (id: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allSelected = visible.length > 0 && selected.size === visible.length;
  const toggleAll = () => setExcluded(allSelected ? new Set(visible.map((t) => t.session.sessionId)) : new Set());

  const filters = (
    <aside className={`analytics-filters ${drawer ? 'open' : ''}`}>
      <div className="analytics-filters-head">
        <div className="brand">TAB</div>
        <span className="muted small">Analytics</span>
        <button className="analytics-drawer-close" onClick={() => setDrawer(false)} aria-label="Close filters">
          ×
        </button>
      </div>
      <section>
        <h3>Date range</h3>
        <div className="segmented wide">
          {PRESETS.map((p) => (
            <button key={p.id} className={preset === p.id ? 'active' : ''} onClick={() => setPreset(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
        {preset === 'custom' && (
          <div className="analytics-dates">
            <label>
              From
              <input type="date" value={customFrom} max={customTo || undefined} onChange={(e) => setCustomFrom(e.target.value)} />
            </label>
            <label>
              To
              <input type="date" value={customTo} min={customFrom || undefined} onChange={(e) => setCustomTo(e.target.value)} />
            </label>
          </div>
        )}
      </section>
      <section>
        <h3>Type</h3>
        <div className="segmented wide">
          {(['all', 'live', 'uploaded'] as const).map((t) => (
            <button key={t} className={typeFilter === t ? 'active' : ''} onClick={() => setTypeFilter(t)}>
              {t === 'all' ? 'All' : t === 'live' ? 'Live' : 'Uploaded'}
            </button>
          ))}
        </div>
      </section>
      <section className="analytics-trips">
        <div className="analytics-trips-head">
          <h3>
            Trips <span className="muted">{tripData ? `${selected.size} / ${visible.length}` : ''}</span>
          </h3>
          <button className="link-button" onClick={toggleAll} disabled={visible.length === 0}>
            {allSelected ? 'Select none' : 'Select all'}
          </button>
        </div>
        <ul>
          {visible.map((t) => {
            const c = calcById.get(t.session.sessionId);
            const id = t.session.sessionId;
            return (
              <li key={id}>
                <label
                  className={selected.has(id) ? 'checked' : ''}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    tripMenu(id, e.clientX, e.clientY);
                  }}
                >
                  <input type="checkbox" checked={selected.has(id)} onChange={() => toggle(id)} />
                  <span className="trip-main">
                    <span className="trip-date">{c ? dayFormat.format(c.startMs) : '…'}</span>
                    <span className="muted small">
                      {c ? `${km(c.stats.distanceMeters)} km · ${formatDuration(c.stats.durationSeconds)}` : ''}
                      {t.uploaded ? ' · uploaded' : ''}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
          {tripData && visible.length === 0 && <li className="muted small analytics-none">No journeys in this range.</li>}
        </ul>
      </section>
      <VersionMark />
    </aside>
  );

  let body: ReactNode;
  if (trips.state === 'loading') {
    body = <StateCard title="Loading journeys…" spinner />;
  } else if (trips.state === 'error') {
    body = (
      <StateCard title="Could not load the analytics">
        The server could not be reached or returned an error ({trips.message}).{' '}
        <button className="pill pill-go" onClick={() => setAttempt((a) => a + 1)}>
          Try again
        </button>
      </StateCard>
    );
  } else if (chosen.length === 0) {
    body = (
      <StateCard title={visible.length === 0 ? 'No journeys in this range' : 'No journeys selected'}>
        {visible.length === 0 ? 'Choose a longer date range or another type.' : 'Tick some trips in the list.'}
      </StateCard>
    );
  } else {
    body = (
      <>
        <Kpis summary={summary} onOpenTrip={openTrip} />
        <AnalyticsMap calcs={chosen} summary={summary} onOpenTrip={openTrip} onTripContextMenu={tripMenu} />
      </>
    );
  }

  return (
    <div className="analytics">
      {filters}
      {drawer && <div className="analytics-scrim" onClick={() => setDrawer(false)} />}
      <main className="analytics-main">
        <header className="analytics-top">
          <button className="pill pill-nav" onClick={() => (window.location.hash = '')}>
            ← Journeys
          </button>
          <button className="pill pill-nav analytics-drawer-open" onClick={() => setDrawer(true)}>
            Filters
          </button>
          <h1>Analytics</h1>
          <span className="muted small">
            {tripData ? `${chosen.length} of ${tripData.length} journeys · ${rangeText(preset, stableRange)}` : rangeText(preset, stableRange)}
          </span>
        </header>
        {body}
        <div className="analytics-tabs segmented" role="tablist">
          <button role="tab" aria-selected={tab === 'journeys'} className={tab === 'journeys' ? 'active' : ''} onClick={() => setTab('journeys')}>
            Journeys
          </button>
          <button role="tab" aria-selected={tab === 'pipeline'} className={tab === 'pipeline' ? 'active' : ''} onClick={() => setTab('pipeline')}>
            Pipeline (IoT health)
          </button>
        </div>
        {tab === 'journeys' ? (
          trips.state === 'ok' && chosen.length > 0 ? (
            <JourneyCharts calcs={chosen} summary={summary} onOpenTrip={openTrip} />
          ) : (
            <p className="muted small analytics-caption">Journey charts appear once journeys are loaded and selected.</p>
          )
        ) : (
          <PipelineCharts pipeline={pipeline} summary={summary} all={all} bucketMinutes={bucketMinutes} range={stableRange} onRetry={() => setAttempt((a) => a + 1)} />
        )}
      </main>
      {del.ui}
    </div>
  );
}

const sortKey = (t: Trip) => Date.parse(t.samples[0]?.timestampUtc ?? t.session.firstSampleUtc ?? t.session.startedAtUtc) || 0;

function rangeText(preset: Preset, range: Range): string {
  if (preset === 'all') return 'all time';
  if (preset !== 'custom') return `last ${preset} days`;
  const f = range.from ? bucketDayFormat.format(range.from) : '…';
  const t = range.to ? bucketDayFormat.format(range.to.getTime() - 1) : 'now';
  return `${f} – ${t}`;
}

function StateCard({ title, children, spinner }: { title: string; children?: ReactNode; spinner?: boolean }) {
  return (
    <div className="card analytics-state">
      {spinner && <div className="spinner" aria-hidden />}
      <h2>{title}</h2>
      {children && <p className="muted">{children}</p>}
    </div>
  );
}

function Kpi({ label, value, unit, sub }: { label: string; value: ReactNode; unit?: string; sub?: ReactNode }) {
  return (
    <div className="tile kpi">
      <div className="tile-label">{label}</div>
      <div className="tile-value">
        {value}
        {unit && <span className="tile-unit"> {unit}</span>}
      </div>
      {sub && <div className="kpi-sub muted">{sub}</div>}
    </div>
  );
}

function Kpis({ summary: s, onOpenTrip }: { summary: Summary; onOpenTrip: (id: string) => void }) {
  const n = Math.max(1, s.trips);
  return (
    <div className="analytics-kpis">
      <Kpi label="Trips" value={s.trips} />
      <Kpi label="Distance" value={km(s.distanceMeters)} unit="km" />
      <Kpi label="Driving time" value={formatDuration(s.durationSeconds)} />
      <Kpi label="Samples" value={s.samples.toLocaleString()} />
      <Kpi label="Average trip" value={km(s.distanceMeters / n)} unit="km" sub={formatDuration(s.durationSeconds / n)} />
      <Kpi label="Avg speed" value={kmh(s.avgSpeedMps)} unit="km/h" sub={`moving ${kmh(s.movingAvgSpeedMps)} km/h`} />
      <Kpi
        label="Top speed"
        value={kmh(s.top?.speedMps ?? 0)}
        unit="km/h"
        sub={
          s.top ? (
            <button className="link-button" onClick={() => onOpenTrip(s.top!.trip.id)}>
              {tripLabel(s.top.trip)} →
            </button>
          ) : (
            '–'
          )
        }
      />
      <Kpi label="Moving" value={pct(s.movingShare)} sub={s.movingShare == null ? '–' : `stopped ${pct(1 - s.movingShare)}`} />
      <Kpi label="Fixes ≤ 25 m" value={pct(s.accurateShare)} sub="accuracy" />
    </div>
  );
}

function ChartCard({ title, caption, children, className }: { title: string; caption?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card chart-card ${className ?? ''}`}>
      <h3>{title}</h3>
      {caption && <p className="muted small chart-caption">{caption}</p>}
      {children}
    </section>
  );
}

function JourneyCharts({ calcs, summary, onOpenTrip }: { calcs: TripCalc[]; summary: Summary; onOpenTrip: (id: string) => void }) {
  const total = summary.bandSeconds.reduce((a, b) => a + b, 0);
  const bars = SPEED_BANDS.map((b, i) => {
    const sec = summary.bandSeconds[i];
    const share = total > 0 ? sec / total : 0;
    return {
      label: b.label,
      value: sec,
      valueLabel: `${hours(sec)} h · ${Math.round(share * 100)}%`,
      detail: `${b.label} km/h: ${formatDuration(sec)} (${(share * 100).toFixed(1)}%)`,
    };
  });
  const dots = calcs
    .filter((c) => c.stats.durationSeconds > 0)
    .map((c) => ({
      id: c.id,
      x: c.stats.durationSeconds / 60,
      y: c.stats.distanceMeters / 1000,
      size: c.stats.maxSpeedMps,
      tooltip: (
        <>
          <b>{tripLabel(c)}</b>
          <div>
            {km(c.stats.distanceMeters)} km · {formatDuration(c.stats.durationSeconds)}
          </div>
          <div>
            avg {kmh(c.stats.avgSpeedMps)} · max {kmh(c.stats.maxSpeedMps)} km/h
          </div>
        </>
      ),
    }));
  // km per minute for the reference line.
  const slope = summary.avgSpeedMps > 0 ? (summary.avgSpeedMps * 60) / 1000 : null;
  return (
    <div className="analytics-charts">
      <ChartCard title="Time in speed bands" caption="km/h, Hungarian speed limits. Time between consecutive track points; GPS gaps and pauses left out.">
        <BarChart bars={bars} color={SERIES.blue} ariaLabel="Time spent in each speed band" />
      </ChartCard>
      <ChartCard title="Distance vs duration" caption="One dot per trip; size is its top speed. Click a dot to open the trip.">
        <Scatter
          dots={dots}
          xLabel="duration (min)"
          yLabel="distance (km)"
          slope={slope}
          slopeLabel={slope ? `avg ${kmh(summary.avgSpeedMps)} km/h` : undefined}
          color={SERIES.blue}
          onClick={onOpenTrip}
          ariaLabel="Distance against duration per trip"
        />
      </ChartCard>
    </div>
  );
}

function LatencyTiles({ latency }: { latency: PipelineData['latency'] | null }) {
  const row = (label: string, l: LatencyStats | undefined, color?: string) => (
    <tr key={label}>
      <th>
        {color && <i className="swatch" style={{ background: color }} />}
        {label}
      </th>
      <td>{formatLatency(l?.count ? l.p50Ms : null)}</td>
      <td>{formatLatency(l?.count ? l.p95Ms : null)}</td>
      <td>{formatLatency(l?.count ? l.maxMs : null)}</td>
      <td className="muted">{l ? l.count.toLocaleString() : '–'}</td>
    </tr>
  );
  return (
    <table className="latency-table">
      <thead>
        <tr>
          <th />
          <th>p50</th>
          <th>p95</th>
          <th>max</th>
          <th>samples</th>
        </tr>
      </thead>
      <tbody>
        {row('Overall', latency?.overall)}
        {row('Live', latency?.live, SERIES.sky)}
        {row('Uploaded', latency?.uploaded, SERIES.blue)}
      </tbody>
    </table>
  );
}

/** Ingest buckets with the empty ones (left out by the backend) filled with zeros. */
function fillBuckets(ingest: PipelineData['ingest'], bucketMinutes: number, range: Range) {
  const step = bucketMinutes * 60_000;
  const known = new Map<number, number>();
  for (const b of ingest) {
    const t = Date.parse(b.bucketStart);
    if (Number.isFinite(t)) known.set(t, (known.get(t) ?? 0) + b.samples);
  }
  if (known.size === 0) return [];
  const times = [...known.keys()];
  // Buckets are aligned like the server's (time_bucket from the epoch); start at the range start when there is one.
  const align = (t: number) => Math.floor(t / step) * step;
  let start = Math.min(...times);
  let end = Math.max(...times);
  if (range.from) start = Math.min(start, align(range.from.getTime()));
  end = Math.max(end, align(Math.min(range.to?.getTime() ?? Date.now(), Date.now())));
  // Server buckets may be offset from our alignment: snap the walk to the first known bucket.
  const offset = (Math.min(...times) - start) % step;
  start += offset;
  const out: { t: number; samples: number }[] = [];
  const MAX_BUCKETS = 1500;
  if ((end - start) / step > MAX_BUCKETS) start = end - MAX_BUCKETS * step;
  for (let t = start; t <= end; t += step) out.push({ t, samples: known.get(t) ?? 0 });
  return out;
}

function PipelineCharts({
  pipeline,
  summary,
  all,
  bucketMinutes,
  range,
  onRetry,
}: {
  pipeline: Load<PipelineData>;
  summary: Summary;
  all: TripCalc[];
  bucketMinutes: number;
  range: Range;
  onRetry: () => void;
}) {
  const latencyBins = LATENCY_LABELS.map((label, i) => ({ label, values: [summary.latencyLive[i], summary.latencyUploaded[i]] }));
  const anyLatency = latencyBins.some((b) => b.values[0] + b.values[1] > 0);

  const buckets = useMemo(() => (pipeline.state === 'ok' ? fillBuckets(pipeline.data.ingest ?? [], bucketMinutes, range) : []), [pipeline, bucketMinutes, range]);
  const ingestBins = buckets.map((b) => ({ label: bucketMinutes >= 360 ? bucketDayFormat.format(b.t) : bucketFormat.format(b.t), values: [b.samples] }));
  const labelEvery = Math.max(1, Math.ceil(ingestBins.length / 6));
  const bucketText = bucketMinutes >= 60 ? `${bucketMinutes / 60} h` : `${bucketMinutes} min`;

  const counts = { ended: 0, revoked: 0, expired: 0, uploaded: 0, open: 0 };
  let paused = 0;
  for (const c of all) {
    const s = c.trip.session;
    if (s.closedAt == null) {
      counts.open++;
      if (s.pausedAt) paused++;
    } else {
      const r = (s.closeReason ?? 'ended') as keyof typeof counts;
      counts[r in counts ? r : 'ended']++;
    }
  }
  const slices = [
    { label: 'Ended', value: counts.ended, color: SERIES.blue },
    { label: 'Uploaded', value: counts.uploaded, color: SERIES.sky },
    { label: 'Expired', value: counts.expired, color: SERIES.amber },
    { label: 'Revoked', value: counts.revoked, color: SERIES.violet },
    { label: 'Open', value: counts.open, color: SERIES.red },
  ];

  const pipelineError =
    pipeline.state === 'error' ? (
      <p className="admin-error small">
        Pipeline statistics unavailable ({pipeline.message}).{' '}
        <button className="link-button" onClick={onRetry}>
          Retry
        </button>
      </p>
    ) : null;

  return (
    <>
      <p className="muted small analytics-caption">
        The IoT data pipeline: phone → SignalR → TimescaleDB. How late samples arrive, how many arrive, and how sessions end.
      </p>
      <div className="analytics-charts">
        <ChartCard title="End-to-end latency" caption="Time from the GPS fix on the phone to its arrival at the server (received − recorded), selected trips." className="span-2">
          <div className="latency-layout">
            <div>
              {anyLatency ? (
                <Histogram
                  bins={latencyBins}
                  series={[
                    { label: 'Live', color: SERIES.sky },
                    { label: 'Uploaded', color: SERIES.blue },
                  ]}
                  ariaLabel="Latency histogram, live and uploaded samples"
                />
              ) : (
                <p className="muted small">No receive times in the selection.</p>
              )}
            </div>
            <div>
              <h4>Percentiles (whole range, server)</h4>
              {pipeline.state === 'loading' && <p className="muted small">Loading…</p>}
              {pipelineError}
              {pipeline.state === 'ok' && <LatencyTiles latency={pipeline.data.latency} />}
              <p className="muted small">Negative values: the phone's clock ran ahead of the server's.</p>
            </div>
          </div>
        </ChartCard>
        <ChartCard title="Ingest throughput" caption={`Samples received per ${bucketText}, all sessions in the range.`}>
          {pipeline.state === 'loading' && <p className="muted small">Loading…</p>}
          {pipelineError}
          {pipeline.state === 'ok' &&
            (ingestBins.length > 0 ? (
              <Histogram
                bins={ingestBins}
                series={[{ label: 'Samples', color: colors.accent }]}
                labelEvery={labelEvery}
                tooltip={(_, i) => (
                  <>
                    <b>{bucketFormat.format(buckets[i].t)}</b>
                    <div>{buckets[i].samples.toLocaleString()} samples</div>
                  </>
                )}
                ariaLabel="Samples received over time"
              />
            ) : (
              <p className="muted small">No samples received in this range.</p>
            ))}
        </ChartCard>
        <ChartCard title="Session lifecycle" caption="How the sessions in the range were closed.">
          <Donut slices={slices} centerLabel="sessions" />
          <div className="lifecycle-now">
            <span>
              <b>{counts.open}</b> open now
            </span>
            <span>
              <b>{paused}</b> paused now
            </span>
          </div>
        </ChartCard>
      </div>
    </>
  );
}
