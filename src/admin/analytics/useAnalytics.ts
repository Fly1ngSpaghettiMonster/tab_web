import { useMemo } from 'react';

import { isGap } from '../../geo/gaps';
import { computeStats, type JourneyStats } from '../../geo/stats';
import { buildTrack, type Track } from '../../live/track';
import type { Trip } from './analyticsApi';

/** Speed bands of the time-in-speed chart (Hungarian limits), lower bounds in km/h. */
export const SPEED_BANDS = [
  { label: '0', from: 0 },
  { label: '1–30', from: 1 },
  { label: '30–50', from: 30 },
  { label: '50–90', from: 50 },
  { label: '90–130', from: 90 },
  { label: '130+', from: 130 },
];

/** Upper bounds (ms) of the latency histogram bins; the last bin is everything above. */
export const LATENCY_EDGES_MS = [500, 1000, 2000, 5000, 10_000, 30_000, 60_000, 600_000, 3_600_000];
export const LATENCY_LABELS = ['< 0.5 s', '0.5–1 s', '1–2 s', '2–5 s', '5–10 s', '10–30 s', '30 s–1 min', '1–10 min', '10 min–1 h', '> 1 h'];

// A stand-still run must last this long to count as a stop.
const MIN_STOP_SECONDS = 10;
// Filtered speed below this counts as standing still (the filter holds 0 while stationary).
const STILL_SPEED_MPS = 0.3;
// Fixes with a reported accuracy worse than this are "coarse" (same limit as the track filter).
export const COARSE_ACCURACY_M = 25;

export type Stop = { lat: number; lon: number; seconds: number };
export type GapMark = { lat: number; lon: number; seconds: number };

/** Everything derived from one journey; computed once per journey and cached. */
export type TripCalc = {
  id: string;
  trip: Trip;
  track: Track;
  stats: JourneyStats;
  startMs: number;
  endMs: number;
  /** Seconds spent in each SPEED_BANDS band (time between consecutive track points, gaps and pauses left out). */
  bandSeconds: number[];
  /** Distance / moving average speed, the moving time computeStats used. */
  movingSeconds: number;
  stops: Stop[];
  gaps: GapMark[];
  /** Samples with a reported accuracy, and how many of those are within COARSE_ACCURACY_M. */
  fixesWithAccuracy: number;
  accurateFixes: number;
  /** Count of samples per LATENCY_EDGES_MS bin (received − recorded). */
  latencyBins: number[];
  /** [west, south, east, north] of the track (raw samples when there is no track), or null. */
  bbox: [number, number, number, number] | null;
};

const cache = new WeakMap<Trip, TripCalc>();

const isStill = (speedMps: number, stationary: boolean) => stationary || speedMps < STILL_SPEED_MPS;

function computeTrip(trip: Trip): TripCalc {
  const { samples } = trip;
  const track = buildTrack(samples, { smooth: true });
  const stats = computeStats(samples);
  const pts = track.points;
  const n = pts.length;

  const bandSeconds = SPEED_BANDS.map(() => 0);
  const stops: Stop[] = [];
  const gaps: GapMark[] = [];
  // A step from point i-1 to i is "continuous" unless a pause (new segment) or a GPS gap lies between.
  let runStart = -1;
  const closeRun = (end: number) => {
    if (runStart < 0) return;
    const seconds = (track.times[end] - track.times[runStart]) / 1000;
    if (seconds >= MIN_STOP_SECONDS) {
      let lat = 0;
      let lon = 0;
      for (let k = runStart; k <= end; k++) {
        lat += pts[k].latitude;
        lon += pts[k].longitude;
      }
      const c = end - runStart + 1;
      stops.push({ lat: lat / c, lon: lon / c, seconds });
    }
    runStart = -1;
  };
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const continuous = i > 0 && pts[i - 1].sample.segment === p.sample.segment && !isGap(pts[i - 1], p);
    if (i > 0 && !continuous) {
      closeRun(i - 1);
      if (pts[i - 1].sample.segment === p.sample.segment) {
        gaps.push({ lat: pts[i - 1].latitude, lon: pts[i - 1].longitude, seconds: (track.times[i] - track.times[i - 1]) / 1000 });
      }
    }
    if (continuous) {
      const dt = Math.max(0, (track.times[i] - track.times[i - 1]) / 1000);
      const kmh = p.speedMps * 3.6;
      let band = 0;
      if (!isStill(p.speedMps, p.stationary)) {
        band = 1;
        for (let b = SPEED_BANDS.length - 1; b >= 1; b--) {
          if (kmh >= SPEED_BANDS[b].from) {
            band = b;
            break;
          }
        }
      }
      bandSeconds[band] += dt;
    }
    if (isStill(p.speedMps, p.stationary)) {
      if (runStart < 0) runStart = i;
    } else {
      closeRun(i - 1);
    }
  }
  if (n > 0) closeRun(n - 1);

  let fixesWithAccuracy = 0;
  let accurateFixes = 0;
  const latencyBins = LATENCY_LABELS.map(() => 0);
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  const extend = (lat: number, lon: number) => {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  };
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.accuracyMeters != null) {
      fixesWithAccuracy++;
      if (s.accuracyMeters <= COARSE_ACCURACY_M) accurateFixes++;
    }
    const rx = trip.rx[i];
    if (Number.isFinite(rx)) {
      const latency = rx - Date.parse(s.timestampUtc);
      let bin = LATENCY_EDGES_MS.findIndex((edge) => latency < edge);
      if (bin < 0) bin = LATENCY_EDGES_MS.length;
      latencyBins[bin]++;
    }
  }
  if (n > 0) for (const p of pts) extend(p.latitude, p.longitude);
  else for (const s of samples) if (s.accuracyMeters == null || s.accuracyMeters <= 1000) extend(s.latitude, s.longitude);

  const startMs = samples.length ? Date.parse(samples[0].timestampUtc) : Date.parse(trip.session.firstSampleUtc ?? trip.session.startedAtUtc);
  const endMs = samples.length ? Date.parse(samples[samples.length - 1].timestampUtc) : startMs;
  return {
    id: trip.session.sessionId,
    trip,
    track,
    stats,
    startMs,
    endMs,
    bandSeconds,
    movingSeconds: stats.movingAvgSpeedMps > 0 ? stats.distanceMeters / stats.movingAvgSpeedMps : 0,
    stops,
    gaps,
    fixesWithAccuracy,
    accurateFixes,
    latencyBins,
    bbox: Number.isFinite(west) ? [west, south, east, north] : null,
  };
}

export function tripCalc(trip: Trip): TripCalc {
  let c = cache.get(trip);
  if (!c) {
    c = computeTrip(trip);
    cache.set(trip, c);
  }
  return c;
}

export type Summary = {
  trips: number;
  distanceMeters: number;
  durationSeconds: number;
  movingSeconds: number;
  samples: number;
  avgSpeedMps: number;
  movingAvgSpeedMps: number;
  top: { speedMps: number; trip: TripCalc } | null;
  /** Share of the banded time spent moving (0..1), null without any time. */
  movingShare: number | null;
  /** Share of fixes within COARSE_ACCURACY_M (0..1), null without any accuracy. */
  accurateShare: number | null;
  bandSeconds: number[];
  latencyLive: number[];
  latencyUploaded: number[];
  bbox: [number, number, number, number] | null;
};

export function summarize(calcs: TripCalc[]): Summary {
  let distanceMeters = 0;
  let durationSeconds = 0;
  let movingSeconds = 0;
  let samples = 0;
  let fixesWithAccuracy = 0;
  let accurateFixes = 0;
  let top: Summary['top'] = null;
  const bandSeconds = SPEED_BANDS.map(() => 0);
  const latencyLive = LATENCY_LABELS.map(() => 0);
  const latencyUploaded = LATENCY_LABELS.map(() => 0);
  let bbox: Summary['bbox'] = null;
  for (const c of calcs) {
    distanceMeters += c.stats.distanceMeters;
    durationSeconds += c.stats.durationSeconds;
    movingSeconds += c.movingSeconds;
    samples += c.trip.samples.length;
    fixesWithAccuracy += c.fixesWithAccuracy;
    accurateFixes += c.accurateFixes;
    if (c.stats.maxSpeedMps > 0 && (!top || c.stats.maxSpeedMps > top.speedMps)) top = { speedMps: c.stats.maxSpeedMps, trip: c };
    c.bandSeconds.forEach((s, i) => (bandSeconds[i] += s));
    const lat = c.trip.uploaded ? latencyUploaded : latencyLive;
    c.latencyBins.forEach((v, i) => (lat[i] += v));
    if (c.bbox) {
      bbox = bbox
        ? [Math.min(bbox[0], c.bbox[0]), Math.min(bbox[1], c.bbox[1]), Math.max(bbox[2], c.bbox[2]), Math.max(bbox[3], c.bbox[3])]
        : [...c.bbox];
    }
  }
  const banded = bandSeconds.reduce((a, b) => a + b, 0);
  return {
    trips: calcs.length,
    distanceMeters,
    durationSeconds,
    movingSeconds,
    samples,
    avgSpeedMps: durationSeconds > 0 ? distanceMeters / durationSeconds : 0,
    movingAvgSpeedMps: movingSeconds > 0 ? distanceMeters / movingSeconds : 0,
    top,
    movingShare: banded > 0 ? 1 - bandSeconds[0] / banded : null,
    accurateShare: fixesWithAccuracy > 0 ? accurateFixes / fixesWithAccuracy : null,
    bandSeconds,
    latencyLive,
    latencyUploaded,
    bbox,
  };
}

/**
 * Per-journey calculations for every trip in the range (each cached, so toggling the selection
 * only re-sums), and the summary of the selected ones.
 */
export function useAnalytics(trips: Trip[] | null, selected: Set<string>) {
  const all = useMemo(() => (trips ?? []).map(tripCalc), [trips]);
  const chosen = useMemo(() => all.filter((c) => selected.has(c.id)), [all, selected]);
  const summary = useMemo(() => summarize(chosen), [chosen]);
  return { all, chosen, summary };
}
