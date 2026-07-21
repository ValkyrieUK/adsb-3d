import type { AircraftStore } from '../aircraft/store';
import { getActiveFeed } from '../feed/feeds';
import { distanceFromHomeNm } from '../core/coords';
import { fmtAltitude, fmtDistance, fmtSpeed } from '../core/units';
import { getWeatherState, refreshWeather, subscribeWeather, weatherLabel } from '../core/weather';
import { computeSolarState } from '../core/astronomy';
import { HOME, subscribeHome } from '../core/config';
import { getSettings, subscribeSettings } from '../core/settings';

type WindowDays = 1 | 7 | 30;

interface SummaryStats {
  period_days: number;
  unique_aircraft: number;
  total_positions: number;
  first_position: string | null;
  last_position: string | null;
  avg_altitude_ft: number | null;
  max_altitude_ft: number | null;
}

interface TimeAnalysisStats {
  period_days: number;
  by_hour: Array<{ hour: number; unique_aircraft: number; positions: number }>;
  by_day_of_week: Array<{ day: string; day_num: number; unique_aircraft: number; positions: number }>;
}

interface RecordItem {
  icao: string;
  registration: string | null;
  type: string | null;
  description: string | null;
  value: number | null;
  unit: string;
  time: string;
  flight: string | null;
}

interface RecordsStats {
  period_days: number;
  records: {
    highest_altitude?: RecordItem;
    fastest_groundspeed?: RecordItem;
  };
}

interface MilitaryStats {
  summary: {
    military: number;
    civilian: number;
    total: number;
    military_percentage: number;
  };
  top_military: Array<{
    icao: string;
    registration: string | null;
    type: string | null;
    description: string | null;
    sightings: number;
    last_seen: string;
  }>;
}

interface TypeStatsItem {
  type: string;
  description: string | null;
  aircraft_count: number;
  total_sightings: number;
  avg_sightings: number;
  military_count: number;
}

interface DatabaseStats {
  database_size: string;
  tables: Array<{ schema: string; table: string; size: string }>;
  compression: {
    enabled: boolean;
    total_chunks: number;
    compressed_chunks: number;
    compression_ratio: number;
  };
  row_counts: Record<string, number>;
}

interface DashboardPayload {
  summary: SummaryStats | null;
  timeAnalysis: TimeAnalysisStats | null;
  records: RecordsStats | null;
  military: MilitaryStats | null;
  types: TypeStatsItem[] | null;
  database: DatabaseStats | null;
  error: string | null;
  loading: boolean;
}

interface LiveSnapshot {
  traffic: number;
  airborne: number;
  ground: number;
  emergency: number;
  military: number;
  special: number;
  climbing: number;
  descending: number;
  level: number;
  avgAltitudeFt: number;
  avgSpeedKt: number;
  farthestNm: number;
  altitudeBands: number[];
  sectors: number[];
}

interface SeriesPoint {
  ts: number;
  value: number;
}

export interface DashboardHandle {
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  destroy(): void;
}

const WINDOW_OPTIONS: WindowDays[] = [1, 7, 30];
const LIVE_HISTORY_LIMIT = 240;
const LIVE_SAMPLE_INTERVAL_MS = 15_000;
const STATS_REFRESH_MS = 12 * 60_000;
const WEATHER_REFRESH_MS = 15 * 60_000;

function bearingFromHome(lat: number, lon: number): number {
  const toRad = Math.PI / 180;
  const lat1 = HOME.lat * toRad;
  const lat2 = lat * toRad;
  const deltaLon = (lon - HOME.lon) * toRad;
  const y = Math.sin(deltaLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2)
    - Math.sin(lat1) * Math.cos(lat2) * Math.cos(deltaLon);
  return (Math.atan2(y, x) / toRad + 360) % 360;
}

export function mountAnalyticsDashboard(store: AircraftStore): DashboardHandle {
  const hostElement = document.getElementById('analytics-dashboard');
  if (!hostElement) {
    return {
      open() {},
      close() {},
      toggle() {},
      isOpen: () => false,
      destroy() {},
    };
  }
  const host = hostElement;

  host.hidden = true;
  host.setAttribute('aria-hidden', 'true');

  host.innerHTML = `
    <div class="analytics-shell">
      <header class="analytics-head">
        <div class="analytics-head-copy">
          <span class="analytics-kicker">Flight intelligence</span>
          <h2>Operations dashboard</h2>
          <p class="analytics-lede">Live traffic trends, weather, and database stats pulled from the active scope.</p>
        </div>
        <div class="analytics-head-actions">
          <span class="analytics-sync" id="analytics-sync" aria-live="polite">live scope</span>
          <div class="analytics-window" role="tablist" aria-label="Stats window">
            ${WINDOW_OPTIONS.map((days) => `<button type="button" class="analytics-window-btn${days === 7 ? ' active' : ''}" data-window="${days}" role="tab">${days === 1 ? '24h' : `${days}d`}</button>`).join('')}
          </div>
          <button type="button" class="analytics-close" id="analytics-close" aria-label="Close analytics dashboard">×</button>
        </div>
      </header>
      <div class="analytics-kpis">
        <article class="analytics-card analytics-card-hero">
          <span class="analytics-card-label">Traffic</span>
          <strong id="analytics-traffic">0</strong>
          <span id="analytics-traffic-meta">aircraft in scope</span>
        </article>
        <article class="analytics-card">
          <span class="analytics-card-label">Airborne</span>
          <strong id="analytics-airborne">0</strong>
          <span id="analytics-airborne-meta">aloft contacts</span>
        </article>
        <article class="analytics-card">
          <span class="analytics-card-label">Ground</span>
          <strong id="analytics-ground">0</strong>
          <span id="analytics-ground-meta">on the surface</span>
        </article>
        <article class="analytics-card">
          <span class="analytics-card-label">Emergency</span>
          <strong id="analytics-emergency">0</strong>
          <span id="analytics-emergency-meta">priority traffic</span>
        </article>
        <article class="analytics-card">
          <span class="analytics-card-label">Farthest</span>
          <strong id="analytics-farthest">0 NM</strong>
          <span id="analytics-farthest-meta">from home</span>
        </article>
        <article class="analytics-card">
          <span class="analytics-card-label">Average speed</span>
          <strong id="analytics-speed">—</strong>
          <span id="analytics-speed-meta">live rolling window</span>
        </article>
      </div>
      <section class="analytics-trends">
        <article class="analytics-panel">
          <header>
            <span class="analytics-panel-label">Live trend</span>
            <h3>Traffic pulse</h3>
          </header>
          <div id="analytics-traffic-spark" class="analytics-spark"></div>
        </article>
        <article class="analytics-panel">
          <header>
            <span class="analytics-panel-label">Live trend</span>
            <h3>Altitude wave</h3>
          </header>
          <div id="analytics-altitude-spark" class="analytics-spark"></div>
        </article>
        <article class="analytics-panel">
          <header>
            <span class="analytics-panel-label">Live trend</span>
            <h3>Speed wave</h3>
          </header>
          <div id="analytics-speed-spark" class="analytics-spark"></div>
        </article>
      </section>
      <section class="analytics-scope-grid" aria-label="Live scope geometry">
        <article class="analytics-panel analytics-panel-wide">
          <header>
            <span class="analytics-panel-label">Vertical picture</span>
            <h3>Altitude distribution</h3>
          </header>
          <div id="analytics-altitude-bands" class="analytics-distribution"></div>
        </article>
        <article class="analytics-panel">
          <header>
            <span class="analytics-panel-label">Bearing load</span>
            <h3>Traffic by sector</h3>
          </header>
          <div id="analytics-sectors" class="analytics-sector-chart"></div>
        </article>
        <article class="analytics-panel">
          <header>
            <span class="analytics-panel-label">Vertical flow</span>
            <h3>Climb / level / descent</h3>
          </header>
          <div class="analytics-flow" id="analytics-flow"></div>
        </article>
      </section>
      <section class="analytics-grid">
        <article class="analytics-panel analytics-panel-wide">
          <header>
            <span class="analytics-panel-label">Traffic rhythm</span>
            <h3>Hourly volume and weekday flow</h3>
          </header>
          <div class="analytics-bars">
            <div>
              <h4>By hour</h4>
              <div id="analytics-by-hour" class="analytics-bar-chart"></div>
            </div>
            <div>
              <h4>By day</h4>
              <div id="analytics-by-day" class="analytics-bar-chart"></div>
            </div>
          </div>
        </article>
        <article class="analytics-panel">
          <header>
            <span class="analytics-panel-label">Fleet mix</span>
            <h3>Top aircraft types</h3>
          </header>
          <div id="analytics-types" class="analytics-list"></div>
        </article>
        <article class="analytics-panel">
          <header>
            <span class="analytics-panel-label">Records</span>
            <h3>Peak scope events</h3>
          </header>
          <div id="analytics-records" class="analytics-records"></div>
        </article>
        <article class="analytics-panel">
          <header>
            <span class="analytics-panel-label">Weather</span>
            <h3 id="analytics-weather-title">Atmosphere</h3>
          </header>
          <div class="analytics-weather">
            <div class="analytics-weather-ring" id="analytics-weather-ring"></div>
            <div class="analytics-weather-copy">
              <strong id="analytics-weather-summary">Waiting for weather</strong>
              <span id="analytics-weather-detail">Day / night and live weather volume appear here.</span>
            </div>
            <dl class="analytics-weather-grid">
              <div><dt>Temp</dt><dd id="analytics-weather-temp">—</dd></div>
              <div><dt>Wind</dt><dd id="analytics-weather-wind">—</dd></div>
              <div><dt>Clouds</dt><dd id="analytics-weather-clouds">—</dd></div>
              <div><dt>Visibility</dt><dd id="analytics-weather-vis">—</dd></div>
            </dl>
          </div>
        </article>
        <article class="analytics-panel">
          <header>
            <span class="analytics-panel-label">Selected window</span>
            <h3>Collection summary</h3>
          </header>
          <dl class="analytics-stats">
            <div><dt>Unique aircraft</dt><dd id="analytics-period-unique">—</dd></div>
            <div><dt>Positions</dt><dd id="analytics-period-positions">—</dd></div>
            <div><dt>Mean altitude</dt><dd id="analytics-period-altitude">—</dd></div>
            <div><dt>Military share</dt><dd id="analytics-period-military">—</dd></div>
          </dl>
        </article>
        <article class="analytics-panel">
          <header>
            <span class="analytics-panel-label">Database</span>
            <h3>Collection health</h3>
          </header>
          <dl class="analytics-stats">
            <div><dt>Database</dt><dd id="analytics-db-size">—</dd></div>
            <div><dt>Rows</dt><dd id="analytics-db-rows">—</dd></div>
            <div><dt>Compression</dt><dd id="analytics-db-compression">—</dd></div>
            <div><dt>Last update</dt><dd id="analytics-db-updated">—</dd></div>
          </dl>
        </article>
      </section>
    </div>
  `;

  const refs = {
    traffic: host.querySelector<HTMLElement>('#analytics-traffic')!,
    trafficMeta: host.querySelector<HTMLElement>('#analytics-traffic-meta')!,
    airborne: host.querySelector<HTMLElement>('#analytics-airborne')!,
    airborneMeta: host.querySelector<HTMLElement>('#analytics-airborne-meta')!,
    ground: host.querySelector<HTMLElement>('#analytics-ground')!,
    groundMeta: host.querySelector<HTMLElement>('#analytics-ground-meta')!,
    emergency: host.querySelector<HTMLElement>('#analytics-emergency')!,
    emergencyMeta: host.querySelector<HTMLElement>('#analytics-emergency-meta')!,
    farthest: host.querySelector<HTMLElement>('#analytics-farthest')!,
    farthestMeta: host.querySelector<HTMLElement>('#analytics-farthest-meta')!,
    speed: host.querySelector<HTMLElement>('#analytics-speed')!,
    speedMeta: host.querySelector<HTMLElement>('#analytics-speed-meta')!,
    trafficSpark: host.querySelector<HTMLElement>('#analytics-traffic-spark')!,
    altitudeSpark: host.querySelector<HTMLElement>('#analytics-altitude-spark')!,
    speedSpark: host.querySelector<HTMLElement>('#analytics-speed-spark')!,
    altitudeBands: host.querySelector<HTMLElement>('#analytics-altitude-bands')!,
    sectors: host.querySelector<HTMLElement>('#analytics-sectors')!,
    flow: host.querySelector<HTMLElement>('#analytics-flow')!,
    byHour: host.querySelector<HTMLElement>('#analytics-by-hour')!,
    byDay: host.querySelector<HTMLElement>('#analytics-by-day')!,
    types: host.querySelector<HTMLElement>('#analytics-types')!,
    records: host.querySelector<HTMLElement>('#analytics-records')!,
    weatherTitle: host.querySelector<HTMLElement>('#analytics-weather-title')!,
    weatherSummary: host.querySelector<HTMLElement>('#analytics-weather-summary')!,
    weatherDetail: host.querySelector<HTMLElement>('#analytics-weather-detail')!,
    weatherRing: host.querySelector<HTMLElement>('#analytics-weather-ring')!,
    weatherTemp: host.querySelector<HTMLElement>('#analytics-weather-temp')!,
    weatherWind: host.querySelector<HTMLElement>('#analytics-weather-wind')!,
    weatherClouds: host.querySelector<HTMLElement>('#analytics-weather-clouds')!,
    weatherVis: host.querySelector<HTMLElement>('#analytics-weather-vis')!,
    periodUnique: host.querySelector<HTMLElement>('#analytics-period-unique')!,
    periodPositions: host.querySelector<HTMLElement>('#analytics-period-positions')!,
    periodAltitude: host.querySelector<HTMLElement>('#analytics-period-altitude')!,
    periodMilitary: host.querySelector<HTMLElement>('#analytics-period-military')!,
    dbSize: host.querySelector<HTMLElement>('#analytics-db-size')!,
    dbRows: host.querySelector<HTMLElement>('#analytics-db-rows')!,
    dbCompression: host.querySelector<HTMLElement>('#analytics-db-compression')!,
    dbUpdated: host.querySelector<HTMLElement>('#analytics-db-updated')!,
    sync: host.querySelector<HTMLElement>('#analytics-sync')!,
    close: host.querySelector<HTMLButtonElement>('#analytics-close')!,
    windowButtons: Array.from(host.querySelectorAll<HTMLButtonElement>('.analytics-window-btn')),
  };

  let currentWindow: WindowDays = 7;
  let destroyed = false;
  let lastSampleAt = 0;
  let lastStatsAt = 0;
  let statsRequest = 0;
  let lastFeedId = getActiveFeed().id;
  let liveSeries = {
    traffic: [] as SeriesPoint[],
    altitude: [] as SeriesPoint[],
    speed: [] as SeriesPoint[],
  };
  let payload: DashboardPayload = {
    summary: null,
    timeAnalysis: null,
    records: null,
    military: null,
    types: null,
    database: null,
    error: null,
    loading: false,
  };

  function setWindow(days: WindowDays): void {
    currentWindow = days;
    for (const btn of refs.windowButtons) {
      btn.classList.toggle('active', Number(btn.dataset.window) === days);
    }
    void loadRemoteStats();
  }

  for (const btn of refs.windowButtons) {
    btn.addEventListener('click', () => setWindow(Number(btn.dataset.window) as WindowDays));
  }

  function open(): void {
    if (destroyed) return;
    host.hidden = false;
    host.setAttribute('aria-hidden', 'false');
    document.body.classList.add('analytics-open');
    sampleLive(true);
    if (Date.now() - lastStatsAt > 60_000) void loadRemoteStats();
    window.setTimeout(() => refs.close.focus({ preventScroll: true }), 0);
  }

  function close(): void {
    host.hidden = true;
    host.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('analytics-open');
  }

  function toggle(): void {
    if (host.hidden) open();
    else close();
  }

  function isOpen(): boolean {
    return !host.hidden;
  }

  const onEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || host.hidden) return;
    event.preventDefault();
    close();
  };
  refs.close.addEventListener('click', close);
  document.addEventListener('keydown', onEscape);

  const unloaders = [
    store.subscribe(() => sampleLive()),
    subscribeWeather(() => renderWeather()),
    subscribeHome(() => {
      void refreshWeather(HOME.lat, HOME.lon);
    }),
    subscribeSettings(() => {
      renderWeather();
    }),
  ];

  function destroy(): void {
    destroyed = true;
    close();
    refs.close.removeEventListener('click', close);
    document.removeEventListener('keydown', onEscape);
    for (const fn of unloaders) fn?.();
    clearInterval(sampleTimer);
    clearInterval(statsTimer);
    clearInterval(weatherTimer);
  }

  function snapshotLive(): LiveSnapshot {
    let airborne = 0;
    let ground = 0;
    let emergency = 0;
    let military = 0;
    let special = 0;
    let climbing = 0;
    let descending = 0;
    let level = 0;
    let farthestNm = 0;
    let totalAltitude = 0;
    let totalSpeed = 0;
    let speedCount = 0;
    let altitudeCount = 0;
    const altitudeBands = [0, 0, 0, 0, 0, 0];
    const sectors = [0, 0, 0, 0, 0, 0, 0, 0];
    for (const aircraft of store.snapshot.values()) {
      if (aircraft.onGround) ground++;
      else airborne++;
      if (aircraft.emergency) emergency++;
      if (aircraft.military) military++;
      if (aircraft.specialInterest || aircraft.privacyIcao || aircraft.ladd) special++;
      const verticalRate = aircraft.verticalRateFpm ?? 0;
      if (verticalRate > 300) climbing++;
      else if (verticalRate < -300) descending++;
      else level++;
      const d = distanceFromHomeNm(aircraft.lat, aircraft.lon);
      if (d > farthestNm) farthestNm = d;
      const altitudeBand = aircraft.onGround
        ? 0
        : aircraft.altFt < 10_000
          ? 1
          : aircraft.altFt < 20_000
            ? 2
            : aircraft.altFt < 30_000
              ? 3
              : aircraft.altFt < 40_000
                ? 4
                : 5;
      altitudeBands[altitudeBand] = (altitudeBands[altitudeBand] ?? 0) + 1;
      const bearing = bearingFromHome(aircraft.lat, aircraft.lon);
      const sector = Math.floor((bearing + 22.5) / 45) % 8;
      sectors[sector] = (sectors[sector] ?? 0) + 1;
      if (!aircraft.onGround) {
        totalAltitude += aircraft.altFt;
        altitudeCount++;
      }
      if (typeof aircraft.groundSpeedKt === 'number') {
        totalSpeed += aircraft.groundSpeedKt;
        speedCount++;
      }
    }
    return {
      traffic: store.snapshot.size,
      airborne,
      ground,
      emergency,
      military,
      special,
      climbing,
      descending,
      level,
      avgAltitudeFt: altitudeCount > 0 ? totalAltitude / altitudeCount : 0,
      avgSpeedKt: speedCount > 0 ? totalSpeed / speedCount : 0,
      farthestNm,
      altitudeBands,
      sectors,
    };
  }

  function sampleLive(force = false): void {
    const now = Date.now();
    const live = snapshotLive();
    renderLive(live);
    if (!force && now - lastSampleAt < LIVE_SAMPLE_INTERVAL_MS * 0.66) return;
    lastSampleAt = now;
    pushPoint(liveSeries.traffic, now, live.traffic);
    pushPoint(liveSeries.altitude, now, live.avgAltitudeFt);
    pushPoint(liveSeries.speed, now, live.avgSpeedKt);
    trimSeries(liveSeries.traffic);
    trimSeries(liveSeries.altitude);
    trimSeries(liveSeries.speed);
    renderLive(live);
  }

  function pushPoint(series: SeriesPoint[], ts: number, value: number): void {
    series.push({ ts, value });
  }

  function trimSeries(series: SeriesPoint[]): void {
    if (series.length > LIVE_HISTORY_LIMIT) {
      series.splice(0, series.length - LIVE_HISTORY_LIMIT);
    }
  }

  function renderLive(live: LiveSnapshot): void {
    refs.traffic.textContent = String(live.traffic);
    refs.trafficMeta.textContent = `${live.airborne} airborne · ${live.ground} ground · ${live.emergency} emergency`;
    refs.airborne.textContent = String(live.airborne);
    refs.airborneMeta.textContent = live.airborne > 0 ? `avg ${fmtAltitude(live.avgAltitudeFt || 0, { compact: true })}` : 'on ground';
    refs.ground.textContent = String(live.ground);
    refs.groundMeta.textContent = `${Math.round(live.ground / Math.max(live.traffic || 1, 1) * 100)}% of scope`;
    refs.emergency.textContent = String(live.emergency);
    refs.emergencyMeta.textContent = live.emergency > 0 ? 'priority aircraft present' : 'no active squawks';
    refs.farthest.textContent = `${fmtDistance(live.farthestNm)} out`;
    refs.farthestMeta.textContent = 'scope edge';
    refs.speed.textContent = live.avgSpeedKt > 0 ? fmtSpeed(live.avgSpeedKt) : '—';
    refs.speedMeta.textContent = live.avgSpeedKt > 0 ? `${Math.round(live.avgSpeedKt)} kt live mean` : 'not enough moving traffic';

    renderDistribution(
      refs.altitudeBands,
      ['Ground', '<10k', '10–20k', '20–30k', '30–40k', '40k+'],
      live.altitudeBands,
    );
    renderDistribution(
      refs.sectors,
      ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'],
      live.sectors,
      true,
    );
    refs.flow.innerHTML = `
      <article class="analytics-flow-item climb"><span>Climbing</span><strong>${live.climbing}</strong><small>above +300 fpm</small></article>
      <article class="analytics-flow-item level"><span>Level</span><strong>${live.level}</strong><small>within ±300 fpm</small></article>
      <article class="analytics-flow-item descend"><span>Descending</span><strong>${live.descending}</strong><small>below −300 fpm</small></article>
      <div class="analytics-flow-flags"><span>${live.military} military</span><span>${live.special} flagged</span></div>
    `;

    renderSparkline(refs.trafficSpark, liveSeries.traffic, 'var(--accent)', 'color-mix(in srgb, var(--accent) 18%, transparent)', (v) => `${v}`);
    renderSparkline(refs.altitudeSpark, liveSeries.altitude, 'var(--good)', 'color-mix(in srgb, var(--good) 18%, transparent)', (v) => fmtAltitude(v, { compact: true }));
    renderSparkline(refs.speedSpark, liveSeries.speed, 'var(--warn)', 'color-mix(in srgb, var(--warn) 18%, transparent)', (v) => Math.round(v).toString());
  }

  function renderDistribution(
    target: HTMLElement,
    labels: string[],
    values: number[],
    compass = false,
  ): void {
    const max = Math.max(...values, 1);
    target.classList.toggle('compass', compass);
    target.innerHTML = labels.map((label, index) => {
      const value = values[index] ?? 0;
      const pct = Math.max(value > 0 ? 8 : 0, (value / max) * 100);
      return `
        <div class="analytics-distribution-item">
          <span>${label}</span>
          <div class="analytics-distribution-track"><i style="--value:${pct}%"></i></div>
          <b>${value}</b>
        </div>`;
    }).join('');
  }

  function renderSparkline(
    hostEl: HTMLElement,
    series: SeriesPoint[],
    stroke: string,
    fill: string,
    labelFn: (value: number) => string,
  ): void {
    if (series.length < 2) {
      hostEl.innerHTML = `<div class="analytics-empty">Waiting for live samples</div>`;
      return;
    }
    const values = series.map((p) => p.value);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = Math.max(1, max - min);
    const width = 420;
    const height = 132;
    const pad = 12;
    const step = (width - pad * 2) / Math.max(series.length - 1, 1);
    const coords = series.map((point, index) => {
      const x = pad + index * step;
      const norm = (point.value - min) / range;
      const y = height - pad - norm * (height - pad * 2);
      return [x, y] as const;
    });
    const path = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    const area = [
      `M ${coords[0]![0].toFixed(1)} ${height - pad}`,
      ...coords.map(([x, y]) => `L ${x.toFixed(1)} ${y.toFixed(1)}`),
      `L ${coords[coords.length - 1]![0].toFixed(1)} ${height - pad}`,
      'Z',
    ].join(' ');
    const last = series[series.length - 1]!;
    hostEl.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" class="analytics-sparkline" role="img" aria-label="${labelFn(last.value)}">
        <defs>
          <linearGradient id="grad-${Math.random().toString(36).slice(2)}" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stop-color="${stroke}" stop-opacity="0.35"></stop>
            <stop offset="100%" stop-color="${stroke}" stop-opacity="0"></stop>
          </linearGradient>
        </defs>
        <path d="${area}" fill="${fill}" opacity="0.9"></path>
        <path d="${path}" fill="none" stroke="${stroke}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"></path>
        <circle cx="${coords[coords.length - 1]![0].toFixed(1)}" cy="${coords[coords.length - 1]![1].toFixed(1)}" r="4.2" fill="${stroke}"></circle>
      </svg>
    `;
  }

  async function loadRemoteStats(): Promise<void> {
    const feed = getActiveFeed();
    const apiBase = feed.apiBase;
    const request = ++statsRequest;
    const fetchJson = async <T,>(path: string): Promise<T | null> => {
      const aborter = new AbortController();
      const timeout = window.setTimeout(() => aborter.abort(), 15_000);
      try {
        const res = await fetch(`${apiBase}${path}`, {
          cache: 'no-store',
          signal: aborter.signal,
        });
        if (!res.ok) return null;
        return (await res.json()) as T;
      } catch {
        return null;
      } finally {
        clearTimeout(timeout);
      }
    };

    payload = { ...payload, loading: true, error: null };
    refs.sync.textContent = 'syncing data';
    refs.sync.classList.add('loading');
    renderStatus();

    const applyPart = <K extends keyof DashboardPayload>(key: K, value: DashboardPayload[K]): void => {
      if (destroyed || request !== statsRequest) return;
      payload = { ...payload, [key]: value };
      renderStatus();
    };

    await Promise.allSettled([
      fetchJson<SummaryStats>(`/stats/summary?days=${currentWindow}`).then((value) => applyPart('summary', value)),
      fetchJson<TimeAnalysisStats>(`/stats/time-analysis?days=${currentWindow}`).then((value) => applyPart('timeAnalysis', value)),
      fetchJson<RecordsStats>(`/stats/records?days=${currentWindow}`).then((value) => applyPart('records', value)),
      fetchJson<MilitaryStats>('/stats/military').then((value) => applyPart('military', value)),
      fetchJson<TypeStatsItem[]>('/stats/aircraft-types?limit=6').then((value) => applyPart('types', value)),
      fetchJson<DatabaseStats>('/stats/database').then((value) => applyPart('database', value)),
    ]);
    if (destroyed || request !== statsRequest) return;
    const hasRemoteData = Boolean(
      payload.summary || payload.timeAnalysis || payload.records
      || payload.military || payload.types || payload.database,
    );
    lastStatsAt = Date.now();
    payload = {
      ...payload,
      error: hasRemoteData ? null : 'Historical analytics unavailable',
      loading: false,
    };
    refs.sync.textContent = hasRemoteData ? 'data current' : 'history offline';
    refs.sync.classList.remove('loading');
    refs.sync.classList.toggle('error', !hasRemoteData);
    renderStatus();
  }

  function renderStatus(): void {
    if (payload.summary) {
      refs.periodUnique.textContent = payload.summary.unique_aircraft.toLocaleString();
      refs.periodPositions.textContent = payload.summary.total_positions.toLocaleString();
      refs.periodAltitude.textContent = payload.summary.avg_altitude_ft === null
        ? '—'
        : fmtAltitude(payload.summary.avg_altitude_ft);
    }
    if (payload.timeAnalysis) {
      renderBars(refs.byHour, payload.timeAnalysis.by_hour.map((item) => ({
        label: `${item.hour}:00`,
        value: item.positions,
      })), 'positions');
      renderBars(refs.byDay, payload.timeAnalysis.by_day_of_week.map((item) => ({
        label: item.day.slice(0, 3),
        value: item.positions,
      })), 'positions');
    }
    if (payload.types) {
      refs.types.innerHTML = payload.types.length === 0
        ? '<div class="analytics-empty">No aircraft-type stats yet</div>'
        : payload.types.map((item) => `
            <article class="analytics-mini-row">
              <div>
                <strong>${escapeHtml(item.type)}</strong>
                <span>${escapeHtml(item.description ?? 'Unknown type')}</span>
              </div>
              <b>${item.aircraft_count}</b>
            </article>
          `).join('');
    }
    if (payload.records?.records) {
      const highestCandidate = payload.records.records.highest_altitude;
      const fastestCandidate = payload.records.records.fastest_groundspeed;
      // readsb occasionally emits one-frame decoder spikes. Until the API's
      // consecutive-sample validator has accepted a record, never turn an
      // obviously impossible value into a celebratory dashboard card.
      const highest = highestCandidate
        && highestCandidate.value !== null
        && highestCandidate.value >= -1_500
        && highestCandidate.value <= 55_000
        ? highestCandidate
        : undefined;
      const fastest = fastestCandidate
        && fastestCandidate.value !== null
        && fastestCandidate.value >= 0
        && fastestCandidate.value <= 750
        ? fastestCandidate
        : undefined;
      refs.records.innerHTML = `
        <article class="analytics-record">
          <span>Highest altitude</span>
          <strong>${highest ? fmtAltitude(highest.value ?? 0) : '—'}</strong>
          <small>${highest ? `${escapeHtml(highest.icao.toUpperCase())}${highest.flight ? ` · ${escapeHtml(highest.flight)}` : ''}` : 'No validated record yet'}</small>
        </article>
        <article class="analytics-record">
          <span>Fastest groundspeed</span>
          <strong>${fastest ? fmtSpeed(fastest.value ?? 0) : '—'}</strong>
          <small>${fastest ? `${escapeHtml(fastest.icao.toUpperCase())}${fastest.flight ? ` · ${escapeHtml(fastest.flight)}` : ''}` : 'No validated record yet'}</small>
        </article>
      `;
    }
    if (payload.military) {
      const s = payload.military.summary;
      refs.periodMilitary.textContent = `${s.military_percentage.toFixed(1)}%`;
    }
    if (payload.database) {
      refs.dbSize.textContent = payload.database.database_size;
      refs.dbRows.textContent = `${payload.database.row_counts.aircraft_positions?.toLocaleString() ?? '0'} positions`;
      refs.dbCompression.textContent = payload.database.compression.enabled
        ? `${payload.database.compression.compressed_chunks}/${payload.database.compression.total_chunks} chunks`
        : 'disabled';
      refs.dbUpdated.textContent = payload.summary
        ? `${payload.summary.period_days}d window`
        : 'live feed';
    }
    renderWeather();
  }

  function renderBars(hostEl: HTMLElement, items: Array<{ label: string; value: number }>, axisLabel: string): void {
    if (items.length === 0) {
      hostEl.innerHTML = `<div class="analytics-empty">No ${axisLabel} data yet</div>`;
      return;
    }
    const max = Math.max(...items.map((item) => item.value), 1);
    hostEl.innerHTML = items.map((item) => `
      <div class="analytics-bar">
        <span>${escapeHtml(item.label)}</span>
        <div class="analytics-bar-track"><div class="analytics-bar-fill" style="width:${Math.max(4, (item.value / max) * 100)}%"></div></div>
        <b>${item.value.toLocaleString()}</b>
      </div>
    `).join('');
  }

  function renderWeather(): void {
    const weather = getWeatherState();
    const solar = computeSolarState(new Date(), HOME.lat, HOME.lon);
    const settings = getSettings();
    refs.weatherTitle.textContent = solar.phase === 'night'
      ? 'Night watch'
      : solar.phase === 'dawn'
        ? 'Twilight watch'
        : 'Day watch';
    const label = weather.loading
      ? 'Loading weather'
      : weather.error
        ? 'Weather offline'
        : weatherLabel(weather.weatherCode, weather.isDay);
    refs.weatherSummary.textContent = label;
    refs.weatherDetail.textContent = weather.error
      ? weather.error
      : `${settings.weatherVolume ? '3D model weather on' : 'Weather layer off'} · sun ${solar.altitudeDeg.toFixed(0)}° · ${solar.daylight > 0.5 ? 'daylight' : 'twilight'}`;
    refs.weatherTemp.textContent = weather.temperatureC === null ? '—' : `${weather.temperatureC.toFixed(1)}°C`;
    refs.weatherWind.textContent = weather.windSpeedKph === null ? '—' : `${Math.round(weather.windSpeedKph)} km/h`;
    refs.weatherClouds.textContent = weather.cloudCoverPct === null ? '—' : `${Math.round(weather.cloudCoverPct)}%`;
    refs.weatherVis.textContent = weather.visibilityKm === null ? '—' : `${weather.visibilityKm.toFixed(weather.visibilityKm < 10 ? 1 : 0)} km`;
    refs.weatherRing.style.setProperty('--weather-phase', solar.phase);
    refs.weatherRing.dataset.phase = solar.phase;
    refs.weatherRing.dataset.day = solar.daylight > 0.5 ? 'day' : 'night';
  }

  function escapeHtml(text: string): string {
    return text
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  const statsTimer = window.setInterval(() => {
    if (destroyed) return;
    const feedId = getActiveFeed().id;
    if (feedId !== lastFeedId) {
      lastFeedId = feedId;
      liveSeries = { traffic: [], altitude: [], speed: [] };
    }
    void loadRemoteStats();
  }, STATS_REFRESH_MS);

  const weatherTimer = window.setInterval(() => {
    if (destroyed) return;
    void refreshWeather(HOME.lat, HOME.lon);
  }, WEATHER_REFRESH_MS);

  const sampleTimer = window.setInterval(() => {
    if (destroyed) return;
    sampleLive();
  }, LIVE_SAMPLE_INTERVAL_MS);

  void refreshWeather(HOME.lat, HOME.lon);
  sampleLive(true);
  void loadRemoteStats();

  return { open, close, toggle, isOpen, destroy };
}
