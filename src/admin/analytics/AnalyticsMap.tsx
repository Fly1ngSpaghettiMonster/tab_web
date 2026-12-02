import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, MapLayerMouseEvent } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// Same worker setup as LiveMap (MapLibre's worker shipped as its own asset).
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useMemo, useRef, useState } from 'react';

import { speedColorExpression, speedScale, type SpeedStop } from '../../geo/speedColors';
import { formatDuration, km } from '../../geo/stats';
import { colors, MAP_STYLE_URL } from '../../theme';
import { COARSE_ACCURACY_M, type Summary, type TripCalc } from './useAnalytics';

maplibregl.setWorkerUrl(workerUrl);

export type MapLayer = 'routes' | 'heat' | 'speed' | 'stops' | 'quality';

export const MAP_LAYERS: { id: MapLayer; label: string }[] = [
  { id: 'routes', label: 'Routes' },
  { id: 'heat', label: 'Heatmap' },
  { id: 'speed', label: 'Speed grid' },
  { id: 'stops', label: 'Stops' },
  { id: 'quality', label: 'GPS quality' },
];

// Grid cell edge for the speed and GPS-quality grids, and the heatmap's pre-binning.
const GRID_METERS = 150;
const HEAT_METERS = 20;
// Cells with fewer track points (or samples) than this are left out.
const MIN_CELL_POINTS = 3;
// Stops of different trips closer than this are one place.
const STOP_MERGE_METERS = 30;
const M_PER_DEG_LAT = 111_320;

const ACCURACY_STOPS: [number, string][] = [
  [5, '#43a047'],
  [15, '#f9a825'],
  [25, '#d32f2f'],
];
const SATELLITE_STOPS: [number, string][] = [
  [4, '#d32f2f'],
  [8, '#f9a825'],
  [12, '#43a047'],
];
// Stops: one hue, light (one trip) to dark (many trips).
const STOP_TRIP_STOPS: [number, string][] = [
  [1, '#f6b38f'],
  [3, '#e0603a'],
  [6, '#9c1d10'],
];

type FC = GeoJSON.FeatureCollection;
const EMPTY: FC = { type: 'FeatureCollection', features: [] };

const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const tripLabel = (c: TripCalc) => dateFormat.format(c.startMs);

function meanLatitude(calcs: TripCalc[]): number {
  let sum = 0;
  let n = 0;
  for (const c of calcs) {
    for (const p of c.track.points) {
      sum += p.latitude;
      n++;
    }
  }
  return n > 0 ? sum / n : 47.5;
}

/** Square cells of about `meters` at the data's latitude. */
function grid(meters: number, latitude: number) {
  const dLat = meters / M_PER_DEG_LAT;
  const dLon = meters / (M_PER_DEG_LAT * Math.max(0.1, Math.cos((latitude * Math.PI) / 180)));
  return {
    key: (lat: number, lon: number) => `${Math.floor(lat / dLat)}:${Math.floor(lon / dLon)}`,
    polygon: (key: string): GeoJSON.Polygon => {
      const [i, j] = key.split(':').map(Number);
      const s = i * dLat;
      const w = j * dLon;
      return { type: 'Polygon', coordinates: [[[w, s], [w + dLon, s], [w + dLon, s + dLat], [w, s + dLat], [w, s]]] };
    },
    center: (key: string): [number, number] => {
      const [i, j] = key.split(':').map(Number);
      return [(j + 0.5) * dLon, (i + 0.5) * dLat];
    },
  };
}

const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

function routesData(calcs: TripCalc[]): FC {
  return {
    type: 'FeatureCollection',
    features: calcs.flatMap((c) => {
      const lines = c.track.parts.map((p) => p.coords).filter((l) => l.length >= 2);
      if (lines.length === 0) return [];
      return [
        {
          type: 'Feature' as const,
          properties: { id: c.id, label: tripLabel(c), km: km(c.stats.distanceMeters), dur: formatDuration(c.stats.durationSeconds) },
          geometry: { type: 'MultiLineString' as const, coordinates: lines },
        },
      ];
    }),
  };
}

function heatData(calcs: TripCalc[]): FC {
  const g = grid(HEAT_METERS, meanLatitude(calcs));
  const cells = new Map<string, number>();
  for (const c of calcs) for (const p of c.track.points) {
    const k = g.key(p.latitude, p.longitude);
    cells.set(k, (cells.get(k) ?? 0) + 1);
  }
  return {
    type: 'FeatureCollection',
    features: [...cells].map(([k, w]) => ({ type: 'Feature', properties: { w }, geometry: { type: 'Point', coordinates: g.center(k) } })),
  };
}

function speedData(calcs: TripCalc[]): FC {
  const g = grid(GRID_METERS, meanLatitude(calcs));
  const cells = new Map<string, { sum: number; n: number }>();
  for (const c of calcs) for (const p of c.track.points) {
    const k = g.key(p.latitude, p.longitude);
    const cell = cells.get(k) ?? { sum: 0, n: 0 };
    cell.sum += p.speedMps;
    cell.n++;
    cells.set(k, cell);
  }
  const features: GeoJSON.Feature[] = [];
  for (const [k, { sum, n }] of cells) {
    if (n < MIN_CELL_POINTS) continue;
    features.push({ type: 'Feature', properties: { kmh: (sum / n) * 3.6, n }, geometry: g.polygon(k) });
  }
  return { type: 'FeatureCollection', features };
}

function stopsData(calcs: TripCalc[]): { data: FC; maxTotal: number } {
  type Cluster = { lat: number; lon: number; count: number; total: number; trips: Set<string> };
  const all = calcs.flatMap((c) => c.stops.map((s) => ({ ...s, id: c.id })));
  // Greedy merge, longest stops first, so a cluster's centre sits at its main stop.
  all.sort((a, b) => b.seconds - a.seconds);
  const lat0 = meanLatitude(calcs);
  const g = grid(STOP_MERGE_METERS, lat0);
  const mPerDegLon = M_PER_DEG_LAT * Math.cos((lat0 * Math.PI) / 180);
  const buckets = new Map<string, Cluster[]>();
  const clusters: Cluster[] = [];
  const dLat = STOP_MERGE_METERS / M_PER_DEG_LAT;
  const dLon = STOP_MERGE_METERS / mPerDegLon;
  for (const s of all) {
    let found: Cluster | null = null;
    let best = STOP_MERGE_METERS;
    for (const di of [-1, 0, 1]) for (const dj of [-1, 0, 1]) {
      for (const cl of buckets.get(g.key(s.lat + di * dLat, s.lon + dj * dLon)) ?? []) {
        const d = Math.hypot((cl.lat - s.lat) * M_PER_DEG_LAT, (cl.lon - s.lon) * mPerDegLon);
        if (d <= best) {
          best = d;
          found = cl;
        }
      }
    }
    if (found) {
      found.count++;
      found.total += s.seconds;
      found.trips.add(s.id);
    } else {
      const cl: Cluster = { lat: s.lat, lon: s.lon, count: 1, total: s.seconds, trips: new Set([s.id]) };
      clusters.push(cl);
      const k = g.key(s.lat, s.lon);
      buckets.set(k, [...(buckets.get(k) ?? []), cl]);
    }
  }
  // Biggest first in the data, so small circles are drawn on top.
  clusters.sort((a, b) => b.total - a.total);
  return {
    maxTotal: clusters[0]?.total ?? 0,
    data: {
      type: 'FeatureCollection',
      features: clusters.map((cl) => ({
        type: 'Feature',
        properties: { count: cl.count, trips: cl.trips.size, total: cl.total, avg: cl.total / cl.count },
        geometry: { type: 'Point', coordinates: [cl.lon, cl.lat] },
      })),
    },
  };
}

function qualityData(calcs: TripCalc[]): { cells: FC; gaps: FC; coarse: FC } {
  const g = grid(GRID_METERS, meanLatitude(calcs));
  const cells = new Map<string, { acc: number[]; sat: number[]; n: number }>();
  const coarse: GeoJSON.Feature[] = [];
  for (const c of calcs) for (const s of c.trip.samples) {
    if (s.accuracyMeters != null && s.accuracyMeters > COARSE_ACCURACY_M) {
      // Very coarse cell fixes land kilometres away; only draw the ones a grid cell can mean something for.
      if (s.accuracyMeters <= 500) coarse.push({ type: 'Feature', properties: { acc: s.accuracyMeters }, geometry: { type: 'Point', coordinates: [s.longitude, s.latitude] } });
      if (s.accuracyMeters > 100) continue;
    }
    const k = g.key(s.latitude, s.longitude);
    const cell = cells.get(k) ?? { acc: [], sat: [], n: 0 };
    if (s.accuracyMeters != null) cell.acc.push(s.accuracyMeters);
    if (s.satellitesUsed != null) cell.sat.push(s.satellitesUsed);
    cell.n++;
    cells.set(k, cell);
  }
  const features: GeoJSON.Feature[] = [];
  for (const [k, cell] of cells) {
    if (cell.n < MIN_CELL_POINTS) continue;
    const acc = median(cell.acc);
    const sat = median(cell.sat);
    features.push({ type: 'Feature', properties: { acc: acc ?? -1, sat: sat ?? -1, n: cell.n }, geometry: g.polygon(k) });
  }
  const gaps: GeoJSON.Feature[] = calcs.flatMap((c) =>
    c.gaps.map((gp) => ({ type: 'Feature' as const, properties: { seconds: gp.seconds }, geometry: { type: 'Point' as const, coordinates: [gp.lon, gp.lat] } })),
  );
  return {
    cells: { type: 'FeatureCollection', features },
    gaps: { type: 'FeatureCollection', features: gaps },
    coarse: { type: 'FeatureCollection', features: coarse },
  };
}

const interpolate = (prop: string, stops: [number, string][]) => ['interpolate', ['linear'], ['get', prop], ...stops.flat()];

// Which MapLibre layers belong to each switcher entry.
const LAYER_IDS: Record<MapLayer, string[]> = {
  routes: ['routes', 'routes-hover', 'routes-hit'],
  heat: ['heat'],
  speed: ['speed', 'speed-outline'],
  stops: ['stops'],
  quality: ['quality', 'quality-outline', 'coarse', 'gaps'],
};

type Props = {
  calcs: TripCalc[];
  summary: Summary;
  onOpenTrip: (id: string) => void;
  /** Right-click (or long-press) on a route: the trip's id and the cursor's client coordinates. */
  onTripContextMenu?: (id: string, x: number, y: number) => void;
};

/** The analytics map: all selected journeys at once, as one of five layers. */
export function AnalyticsMap({ calcs, summary, onOpenTrip, onTripContextMenu }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const [ready, setReady] = useState(false);
  const [layer, setLayer] = useState<MapLayer>('routes');
  const [qualityBy, setQualityBy] = useState<'accuracy' | 'satellites'>('accuracy');
  const onOpenRef = useRef(onOpenTrip);
  onOpenRef.current = onOpenTrip;
  const onContextRef = useRef(onTripContextMenu);
  onContextRef.current = onTripContextMenu;

  // The app's speed colours, anchored at the moving average and top speed of the selection.
  const speedStops: SpeedStop[] = useMemo(
    () => speedScale((summary.movingAvgSpeedMps || summary.avgSpeedMps) * 3.6, (summary.top?.speedMps ?? 0) * 3.6),
    [summary],
  );

  // Only the active layer's data is built.
  const data = useMemo(() => {
    switch (layer) {
      case 'routes':
        return { routes: routesData(calcs) };
      case 'heat':
        return { heat: heatData(calcs) };
      case 'speed':
        return { speed: speedData(calcs) };
      case 'stops': {
        const s = stopsData(calcs);
        return { stops: s.data, maxStop: s.maxTotal };
      }
      case 'quality': {
        const q = qualityData(calcs);
        return { quality: q.cells, gaps: q.gaps, coarse: q.coarse };
      }
    }
  }, [layer, calcs]);

  useEffect(() => {
    const map = new maplibregl.Map({
      container: containerRef.current!,
      style: MAP_STYLE_URL,
      center: [19.04, 47.5],
      zoom: 10,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10, maxWidth: '240px', className: 'analytics-popup' });
    popupRef.current = popup;

    map.on('load', () => {
      for (const id of ['routes', 'heat', 'speed', 'stops', 'quality', 'gaps', 'coarse']) map.addSource(id, { type: 'geojson', data: EMPTY });
      const lineLayout = { 'line-join': 'round', 'line-cap': 'round' } as const;
      map.addLayer({ id: 'routes', type: 'line', source: 'routes', layout: lineLayout, paint: { 'line-color': colors.primary, 'line-width': 2.5, 'line-opacity': 0.35 } });
      map.addLayer({
        id: 'routes-hover',
        type: 'line',
        source: 'routes',
        layout: lineLayout,
        filter: ['==', ['get', 'id'], ''],
        paint: { 'line-color': colors.accent, 'line-width': 5, 'line-opacity': 0.95 },
      });
      map.addLayer({ id: 'routes-hit', type: 'line', source: 'routes', layout: lineLayout, paint: { 'line-color': '#000', 'line-width': 14, 'line-opacity': 0.01 } });
      map.addLayer({
        id: 'heat',
        type: 'heatmap',
        source: 'heat',
        paint: {
          // One weight unit per track point (about a second spent there); a minute saturates a 20 m cell.
          'heatmap-weight': ['interpolate', ['linear'], ['get', 'w'], 0, 0, 60, 1],
          'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 13, 1.2, 16, 2],
          'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 8, 4, 12, 10, 15, 22, 18, 40],
          'heatmap-opacity': 0.85,
          'heatmap-color': [
            'interpolate',
            ['linear'],
            ['heatmap-density'],
            0,
            'rgba(2,158,225,0)',
            0.15,
            'rgba(2,158,225,0.45)',
            0.4,
            '#3b63b8',
            0.7,
            '#f9a825',
            1,
            '#d32f2f',
          ],
        },
      });
      map.addLayer({ id: 'speed', type: 'fill', source: 'speed', paint: { 'fill-color': '#888', 'fill-opacity': 0.7 } });
      map.addLayer({ id: 'speed-outline', type: 'line', source: 'speed', paint: { 'line-color': '#fff', 'line-width': 0.5, 'line-opacity': 0.6 } });
      map.addLayer({ id: 'quality', type: 'fill', source: 'quality', paint: { 'fill-color': '#888', 'fill-opacity': 0.65 } });
      map.addLayer({ id: 'quality-outline', type: 'line', source: 'quality', paint: { 'line-color': '#fff', 'line-width': 0.5, 'line-opacity': 0.6 } });
      map.addLayer({
        id: 'coarse',
        type: 'circle',
        source: 'coarse',
        paint: { 'circle-radius': 2.5, 'circle-color': '#6b7785', 'circle-opacity': 0.55 },
      });
      map.addLayer({
        id: 'gaps',
        type: 'circle',
        source: 'gaps',
        paint: { 'circle-radius': 6, 'circle-color': colors.danger, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 },
      });
      map.addLayer({
        id: 'stops',
        type: 'circle',
        source: 'stops',
        paint: {
          'circle-color': interpolate('trips', STOP_TRIP_STOPS) as maplibregl.ExpressionSpecification,
          'circle-opacity': 0.8,
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 1.5,
          'circle-radius': 6,
        },
      });

      const show = (e: MapLayerMouseEvent, html: string) => {
        map.getCanvas().style.cursor = 'pointer';
        popup.setLngLat(e.lngLat).setHTML(html).addTo(map);
      };
      const hide = () => {
        map.getCanvas().style.cursor = '';
        popup.remove();
      };
      map.on('mousemove', 'routes-hit', (e) => {
        const f = e.features?.[0];
        if (!f) return;
        const p = f.properties as { id: string; label: string; km: string; dur: string };
        map.setFilter('routes-hover', ['==', ['get', 'id'], p.id]);
        show(e, `<b>${p.label}</b><br>${p.km} km · ${p.dur}<br><span class="muted">Click to open</span>`);
      });
      map.on('mouseleave', 'routes-hit', () => {
        map.setFilter('routes-hover', ['==', ['get', 'id'], '']);
        hide();
      });
      map.on('click', 'routes-hit', (e) => {
        const id = e.features?.[0]?.properties?.id;
        if (typeof id === 'string') onOpenRef.current(id);
      });
      map.on('contextmenu', 'routes-hit', (e) => {
        const id = e.features?.[0]?.properties?.id;
        if (typeof id !== 'string' || !onContextRef.current) return;
        e.preventDefault();
        e.originalEvent.preventDefault();
        hide();
        onContextRef.current(id, e.originalEvent.clientX, e.originalEvent.clientY);
      });
      map.on('mousemove', 'speed', (e) => {
        const p = e.features?.[0]?.properties;
        if (p) show(e, `<b>${Number(p.kmh).toFixed(0)} km/h</b> mean speed<br>${p.n} track points`);
      });
      map.on('mouseleave', 'speed', hide);
      map.on('mousemove', 'stops', (e) => {
        const p = e.features?.[0]?.properties;
        if (p)
          show(
            e,
            `<b>${p.count} stop${p.count == 1 ? '' : 's'}</b> · ${p.trips} trip${p.trips == 1 ? '' : 's'}<br>Total ${formatDuration(Number(p.total))}<br>Average ${formatDuration(Number(p.avg))}`,
          );
      });
      map.on('mouseleave', 'stops', hide);
      map.on('mousemove', 'quality', (e) => {
        const p = e.features?.[0]?.properties;
        if (!p) return;
        const acc = Number(p.acc) >= 0 ? `±${Number(p.acc).toFixed(1)} m` : '–';
        const sat = Number(p.sat) >= 0 ? `${Number(p.sat)}` : '–';
        show(e, `Median accuracy <b>${acc}</b><br>Median satellites used <b>${sat}</b><br>${p.n} fixes`);
      });
      map.on('mouseleave', 'quality', hide);
      map.on('mousemove', 'gaps', (e) => {
        const p = e.features?.[0]?.properties;
        if (p) show(e, `<b>GPS gap</b><br>${formatDuration(Number(p.seconds))} without an accurate fix`);
      });
      map.on('mouseleave', 'gaps', hide);
      setReady(true);
    });

    const ro = new ResizeObserver(() => map.resize());
    ro.observe(containerRef.current!);
    return () => {
      ro.disconnect();
      popup.remove();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Show only the active layer's MapLibre layers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    popupRef.current?.remove();
    map.getCanvas().style.cursor = '';
    for (const [key, ids] of Object.entries(LAYER_IDS)) {
      for (const id of ids) map.setLayoutProperty(id, 'visibility', key === layer ? 'visible' : 'none');
    }
  }, [layer, ready]);

  // Feed the active layer's data; the other sources are emptied to keep the map light.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const set = (id: string, fc: FC | undefined) => (map.getSource(id) as GeoJSONSource).setData(fc ?? EMPTY);
    set('routes', data.routes);
    set('heat', data.heat);
    set('speed', data.speed);
    set('stops', data.stops);
    set('quality', data.quality);
    set('gaps', data.gaps);
    set('coarse', data.coarse);
    if (data.stops) {
      const max = Math.max(1, data.maxStop ?? 1);
      map.setPaintProperty('stops', 'circle-radius', ['interpolate', ['linear'], ['sqrt', ['get', 'total']], 0, 4, Math.sqrt(max), 24]);
    }
  }, [data, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.setPaintProperty('speed', 'fill-color', speedColorExpression(speedStops) as maplibregl.ExpressionSpecification);
  }, [speedStops, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const prop = qualityBy === 'accuracy' ? 'acc' : 'sat';
    map.setPaintProperty('quality', 'fill-color', interpolate(prop, qualityBy === 'accuracy' ? ACCURACY_STOPS : SATELLITE_STOPS) as maplibregl.ExpressionSpecification);
    // Cells without the chosen value (-1) are hidden.
    map.setFilter('quality', ['>=', ['get', prop], 0]);
    map.setFilter('quality-outline', ['>=', ['get', prop], 0]);
  }, [qualityBy, ready]);

  // Fit to the selection whenever its extent changes.
  const bboxKey = summary.bbox?.map((v) => v.toFixed(5)).join(',') ?? '';
  const fittedRef = useRef(false);
  useEffect(() => {
    const map = mapRef.current;
    const b = summary.bbox;
    if (!map || !ready || !b) return;
    map.fitBounds(
      [
        [b[0], b[1]],
        [b[2], b[3]],
      ],
      { padding: 48, maxZoom: 15, duration: fittedRef.current ? 600 : 0 },
    );
    fittedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bboxKey, ready]);

  return (
    <div className="analytics-map card">
      <div className="analytics-map-canvas" ref={containerRef} />
      <div className="analytics-map-switch segmented" role="tablist" aria-label="Map layer">
        {MAP_LAYERS.map((l) => (
          <button key={l.id} role="tab" aria-selected={layer === l.id} className={layer === l.id ? 'active' : ''} onClick={() => setLayer(l.id)}>
            {l.label}
          </button>
        ))}
      </div>
      <div className="analytics-legend">
        <MapLegend layer={layer} speedStops={speedStops} maxStop={data.maxStop ?? 0} qualityBy={qualityBy} onQualityBy={setQualityBy} />
      </div>
    </div>
  );
}

function Ramp({ stops, format }: { stops: [number, string][]; format: (v: number) => string }) {
  const gradient = `linear-gradient(to right, ${stops.map(([, c]) => c).join(', ')})`;
  return (
    <div className="legend-ramp">
      <div className="legend-bar" style={{ background: gradient }} />
      <div className="legend-ticks">
        {stops.map(([v]) => (
          <span key={v}>{format(v)}</span>
        ))}
      </div>
    </div>
  );
}

function MapLegend(props: {
  layer: MapLayer;
  speedStops: SpeedStop[];
  maxStop: number;
  qualityBy: 'accuracy' | 'satellites';
  onQualityBy: (v: 'accuracy' | 'satellites') => void;
}) {
  switch (props.layer) {
    case 'routes':
      return (
        <>
          <div className="legend-title">All routes</div>
          <div className="legend-row">
            <i className="legend-line" style={{ background: colors.primary, opacity: 0.35 }} /> once
            <i className="legend-line" style={{ background: colors.primary, opacity: 0.8 }} /> often driven
          </div>
          <div className="legend-note">Hover a route to highlight it, click to open it.</div>
        </>
      );
    case 'heat':
      return (
        <>
          <div className="legend-title">Time spent</div>
          <Ramp stops={[[0, 'rgba(2,158,225,0.45)'], [1, '#3b63b8'], [2, '#f9a825'], [3, '#d32f2f']]} format={(v) => (v === 0 ? 'little' : v === 3 ? 'most' : '')} />
          <div className="legend-note">One fix per second: density is time.</div>
        </>
      );
    case 'speed':
      return (
        <>
          <div className="legend-title">Mean speed · 150 m cells</div>
          <Ramp stops={props.speedStops.map((s) => [s.kmh, s.color])} format={(v) => `${v.toFixed(0)}`} />
          <div className="legend-note">km/h; centred on the moving average</div>
        </>
      );
    case 'stops':
      return (
        <>
          <div className="legend-title">Stops ≥ 10 s</div>
          <Ramp stops={STOP_TRIP_STOPS} format={(v) => `${v}${v === 6 ? '+' : ''}`} />
          <div className="legend-note">Colour: trips that stopped there. Size: total stop time (largest {formatDuration(props.maxStop)}).</div>
        </>
      );
    case 'quality':
      return (
        <>
          <div className="legend-title">
            GPS quality ·{' '}
            <span className="segmented small-seg">
              <button className={props.qualityBy === 'accuracy' ? 'active' : ''} onClick={() => props.onQualityBy('accuracy')}>
                Accuracy
              </button>
              <button className={props.qualityBy === 'satellites' ? 'active' : ''} onClick={() => props.onQualityBy('satellites')}>
                Satellites
              </button>
            </span>
          </div>
          {props.qualityBy === 'accuracy' ? (
            <Ramp stops={ACCURACY_STOPS} format={(v) => `${v === 5 ? '≤ ' : v === 25 ? '≥ ' : ''}${v} m`} />
          ) : (
            <Ramp stops={SATELLITE_STOPS} format={(v) => `${v === 4 ? '≤ ' : v === 12 ? '≥ ' : ''}${v}`} />
          )}
          <div className="legend-row">
            <i className="legend-dot" style={{ background: colors.danger }} /> GPS gap
            <i className="legend-dot small" style={{ background: '#6b7785' }} /> coarse fix (&gt; 25 m)
          </div>
        </>
      );
  }
}
