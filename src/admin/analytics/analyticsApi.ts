import type { GpsSample } from '../../geo/stats';
import { UnauthorizedError, type AdminSession } from '../adminApi';

/** Samples of one session in columns (GET /api/admin/analytics/samples), one entry per sample. */
type SampleColumns = {
  seq: number[];
  seg: number[];
  /** Fix time, unix ms. */
  t: number[];
  /** When the backend received the sample, unix ms. */
  rx: number[];
  lat: number[];
  lon: number[];
  spd: (number | null)[];
  spdAcc: (number | null)[];
  acc: (number | null)[];
  alt: (number | null)[];
  head: (number | null)[];
  brgAcc: (number | null)[];
  satU: (number | null)[];
  satV: (number | null)[];
  prov: (string | null)[];
};

type SamplesResponse = { sessions: { session: AdminSession; samples: SampleColumns }[] };

export type LatencyStats = { count: number; p50Ms: number | null; p95Ms: number | null; maxMs: number | null };

/** GET /api/admin/analytics/pipeline */
export type PipelineData = {
  ingest: { bucketStart: string; samples: number; sessions: number }[];
  latency: { overall: LatencyStats; live: LatencyStats; uploaded: LatencyStats };
};

/** One journey with its samples in the shape the shared geo code uses. */
export type Trip = {
  session: AdminSession;
  samples: GpsSample[];
  /** received_at of each sample (unix ms), parallel to `samples`. */
  rx: number[];
  /** Sent by the phone after the trip instead of live. */
  uploaded: boolean;
};

export type Range = { from: Date | null; to: Date | null };

function query(params: Record<string, string | number | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}

async function getJson<T>(url: string, key: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { headers: { 'X-Admin-Key': key }, cache: 'no-store', signal });
  if (res.status === 401) throw new UnauthorizedError('unauthorized');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const columnsToSamples = (c: SampleColumns): GpsSample[] => {
  const n = Math.min(c.seq?.length ?? 0, c.t?.length ?? 0, c.lat?.length ?? 0, c.lon?.length ?? 0);
  const out: GpsSample[] = new Array(n);
  const at = <T,>(col: T[] | undefined, i: number): T | null => (col && i < col.length ? (col[i] ?? null) : null);
  for (let i = 0; i < n; i++) {
    out[i] = {
      journeyId: 0,
      sequence: c.seq[i],
      segment: at(c.seg, i) ?? 0,
      timestampUtc: new Date(c.t[i]).toISOString(),
      latitude: c.lat[i],
      longitude: c.lon[i],
      speedMps: at(c.spd, i),
      accuracyMeters: at(c.acc, i),
      altitudeMeters: at(c.alt, i),
      heading: at(c.head, i),
      provider: at(c.prov, i),
      satellitesUsed: at(c.satU, i),
      satellitesInView: at(c.satV, i),
      speedAccuracyMps: at(c.spdAcc, i),
      bearingAccuracyDeg: at(c.brgAcc, i),
    };
  }
  return out;
};

/** Every journey in the range with all its samples, sorted by sequence. */
export async function fetchTrips(key: string, range: Range, signal?: AbortSignal): Promise<Trip[]> {
  const body = await getJson<SamplesResponse>(
    `/api/admin/analytics/samples${query({ from: range.from?.toISOString(), to: range.to?.toISOString() })}`,
    key,
    signal,
  );
  return (body.sessions ?? []).map(({ session, samples }) => {
    const converted = columnsToSamples(samples);
    const rx = converted.map((_, i) => samples.rx?.[i] ?? NaN);
    // The geo code expects the samples in sequence order; keep rx alongside.
    const order = converted.map((_, i) => i);
    if (converted.some((s, i) => i > 0 && s.sequence < converted[i - 1].sequence)) order.sort((a, b) => converted[a].sequence - converted[b].sequence);
    return {
      session,
      samples: order.map((i) => converted[i]),
      rx: order.map((i) => rx[i]),
      uploaded: session.closeReason === 'uploaded',
    };
  });
}

export async function fetchPipeline(key: string, range: Range, bucketMinutes: number, signal?: AbortSignal): Promise<PipelineData> {
  return getJson<PipelineData>(
    `/api/admin/analytics/pipeline${query({ from: range.from?.toISOString(), to: range.to?.toISOString(), bucketMinutes })}`,
    key,
    signal,
  );
}
