import type { AircraftStore } from '../aircraft/store';
import { distanceFromHomeNm } from '../core/coords';
import { calculateSeparation, classifyAltitudeBand } from '../core/flight-geometry';
import { HOME } from '../core/config';
import { getSettings, updateSettings } from '../core/settings';
import type { Aircraft } from '../core/types';
import { fmtAltitude, fmtDistance, fmtSpeed } from '../core/units';

export type CameraPreset = 'overview' | 'top' | 'horizon' | 'selected' | 'cinematic';

export interface MissionControlOptions {
  store: AircraftStore;
  getSelected: () => string | null;
  onSelect: (hex: string | null) => void;
  onCameraPreset: (preset: CameraPreset) => boolean;
  onRecenter: () => void;
  /** Open the full analytics workspace when the host application provides it. */
  onOpenAnalytics?: () => void;
}

export interface MissionControlHandle {
  setSelection(hex: string | null): void;
  setAnalyticsActive(active: boolean): void;
  toggle(): void;
}

type EventTone = 'info' | 'notable' | 'alert';

interface ScopeEvent {
  id: number;
  at: number;
  tone: EventTone;
  title: string;
  detail: string;
  hex: string | null;
}

interface Command {
  id: string;
  title: string;
  group: string;
  shortcut?: string;
  run: () => void;
}

const WATCHLIST_KEY = 'adsb3d_watchlist_v1';
const MAX_EVENTS = 22;
const DEG = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function ident(a: Aircraft): string {
  return a.callsign ?? a.registration ?? a.hex.toUpperCase();
}

function detailIdent(a: Aircraft): string {
  const secondary = a.registration ?? a.typeCode ?? a.hex.toUpperCase();
  return `${ident(a)} · ${secondary}`;
}

function loadWatchlist(): Set<string> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(WATCHLIST_KEY) ?? '[]') as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

function saveWatchlist(watchlist: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(WATCHLIST_KEY, JSON.stringify([...watchlist]));
  } catch {
    // Storage can be unavailable in private browsing; keep the session copy.
  }
}

function bearingFromHome(a: Aircraft): number {
  const east = (a.lon - HOME.lon) * Math.cos(HOME.lat * DEG);
  const north = a.lat - HOME.lat;
  return (Math.atan2(east, north) * RAD_TO_DEG + 360) % 360;
}

function relativeTime(ms: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 5) return 'now';
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m`;
}

function spotlightScore(a: Aircraft): number {
  let score = distanceFromHomeNm(a.lat, a.lon) * 0.08 + a.altFt / 20_000;
  if (a.emergency) score += 10_000;
  if (a.specialInterest) score += 800;
  if (a.military) score += 420;
  if (a.privacyIcao || a.ladd) score += 180;
  if (a.verticalRateFpm !== null) score += Math.min(100, Math.abs(a.verticalRateFpm) / 30);
  return score;
}

export function mountMissionControl(options: MissionControlOptions): MissionControlHandle {
  const { store } = options;
  const watchlist = loadWatchlist();
  const events: ScopeEvent[] = [];
  let eventId = 0;
  let previous = new Map<string, Aircraft>();
  let initialized = false;
  let selectedHex: string | null = options.getSelected();
  let measuring = false;
  let measureA: string | null = null;
  let measureB: string | null = null;
  let cinematic = false;

  const shell = document.createElement('div');
  shell.id = 'ops-shell';
  shell.innerHTML = `
    <nav class="ops-rail" aria-label="Airspace tools">
      <button class="ops-rail-brand" type="button" data-action="home" aria-label="Recenter scope">
        <svg viewBox="0 0 28 28" aria-hidden="true"><path d="M14 2.5 16.1 11l8.4 3-8.4 3L14 25.5 11.9 17l-8.4-3 8.4-3L14 2.5Z"/></svg>
      </button>
      <span class="ops-rail-rule"></span>
      <button class="ops-rail-button" type="button" data-action="intelligence" aria-label="Open airspace intelligence" aria-pressed="false">
        <span class="ops-rail-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><path d="M12 12 18 7M12 5v2M19 12h-2M12 17v2M5 12h2"/></svg></span><span>Intel</span>
      </button>
      <button class="ops-rail-button" type="button" data-action="analytics" aria-label="Open operations analytics" aria-pressed="false">
        <span class="ops-rail-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 19V11M12 19V5M19 19V8M3 19h18"/></svg></span><span>Analytics</span>
      </button>
      <button class="ops-rail-button" type="button" data-action="measure" aria-label="Measure aircraft separation" aria-pressed="false">
        <span class="ops-rail-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4"/></svg></span><span>Measure</span>
      </button>
      <button class="ops-rail-button" type="button" data-action="watch" aria-label="Open watchlist">
        <span class="ops-rail-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z"/></svg></span><span>Watch</span><b class="ops-rail-badge" data-role="watch-count">0</b>
      </button>
      <span class="ops-rail-spacer"></span>
      <button class="ops-rail-button" type="button" data-action="commands" aria-label="Open command palette">
        <span class="ops-rail-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m4 7 4 5-4 5M11 17h8"/></svg></span><span>Command</span>
      </button>
    </nav>

    <section class="ops-glance" aria-label="Live airspace summary">
      <div class="ops-glance-status"><i></i><span>Live scope</span></div>
      <div><strong data-role="glance-air">0</strong><span>airborne</span></div>
      <div><strong data-role="glance-movement">0</strong><span>changing level</span></div>
      <div><strong data-role="glance-range">—</strong><span>furthest return</span></div>
      <button type="button" data-action="intelligence">Open intelligence <span>→</span></button>
    </section>

    <aside class="mc-drawer" id="mission-control" hidden aria-label="Airspace intelligence">
      <header class="mc-header">
        <div><span class="mc-overline">Live analysis</span><h2>Airspace intelligence</h2></div>
        <button type="button" class="mc-close" data-action="close-intelligence" aria-label="Close intelligence">×</button>
      </header>
      <div class="mc-scroll">
        <section class="mc-spotlight" data-role="spotlight"></section>
        <section class="mc-metric-grid" aria-label="Traffic metrics">
          <article><span>On scope</span><strong data-role="metric-total">0</strong><small data-role="metric-total-note">waiting for feed</small></article>
          <article><span>Vertical activity</span><strong data-role="metric-vertical">0</strong><small data-role="metric-vertical-note">0 climb · 0 descend</small></article>
          <article><span>Special traffic</span><strong data-role="metric-special">0</strong><small data-role="metric-special-note">military + flagged</small></article>
          <article><span>Coverage edge</span><strong data-role="metric-range">—</strong><small data-role="metric-range-note">furthest position</small></article>
        </section>
        <section class="mc-section">
          <div class="mc-section-heading"><div><span class="mc-overline">Traffic profile</span><h3>Altitude distribution</h3></div><span data-role="peak-band">—</span></div>
          <div class="mc-altitude" data-role="altitude-bars"></div>
        </section>
        <section class="mc-section">
          <div class="mc-section-heading"><div><span class="mc-overline">Bearing from receiver</span><h3>Sector load</h3></div><span data-role="busy-sector">—</span></div>
          <div class="mc-sectors" data-role="sectors"></div>
        </section>
        <section class="mc-section mc-measure-card" data-role="measure-card">
          <div class="mc-section-heading"><div><span class="mc-overline">Geometry tool</span><h3>Aircraft separation</h3></div><button type="button" data-action="measure">Start</button></div>
          <div class="mc-measure-empty" data-role="measure-empty">Choose two aircraft to calculate range, vertical separation, closing speed and closest approach.</div>
          <div class="mc-measure-result" data-role="measure-result" hidden></div>
        </section>
        <section class="mc-section">
          <div class="mc-section-heading"><div><span class="mc-overline">Persistent across visits</span><h3>Watchlist</h3></div><span data-role="watch-heading-count">0 saved</span></div>
          <div class="mc-watch-list" data-role="watch-list"></div>
        </section>
        <section class="mc-section">
          <div class="mc-section-heading"><div><span class="mc-overline">This session</span><h3>Scope activity</h3></div><span>latest first</span></div>
          <ol class="mc-events" data-role="events"></ol>
        </section>
      </div>
    </aside>

    <div class="camera-dock" aria-label="Camera views">
      <span>View</span>
      <button type="button" data-camera="overview" title="Overview (1)">Overview</button>
      <button type="button" data-camera="top" title="Top-down (2)">Plan</button>
      <button type="button" data-camera="horizon" title="Low horizon (3)">Horizon</button>
      <button type="button" data-camera="selected" title="Selected aircraft (4)">Target</button>
      <button type="button" data-camera="cinematic" title="Cinematic orbit (5)">Orbit</button>
    </div>

    <section class="measure-hud" data-role="measure-hud" hidden aria-live="polite"></section>
    <div class="ops-toasts" data-role="toasts" aria-live="polite"></div>

    <div class="command-layer" data-role="command-layer" hidden>
      <button type="button" class="command-backdrop" data-action="close-commands" aria-label="Close command palette"></button>
      <section class="command-palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <header><span>⌘</span><input type="search" data-role="command-input" placeholder="Type a command…" autocomplete="off" /><kbd>Esc</kbd></header>
        <div class="command-results" data-role="command-results"></div>
        <footer><span><kbd>↑</kbd><kbd>↓</kbd> navigate</span><span><kbd>↵</kbd> run</span><span>ADS-B 3D command desk</span></footer>
      </section>
    </div>
  `;
  document.body.append(shell);

  const get = <T extends Element>(selector: string): T => {
    const el = shell.querySelector<T>(selector);
    if (!el) throw new Error(`Mission control element missing: ${selector}`);
    return el;
  };
  const role = <T extends HTMLElement>(name: string): T => get<T>(`[data-role="${name}"]`);

  const drawer = get<HTMLElement>('#mission-control');
  const intelButtons = Array.from(shell.querySelectorAll<HTMLButtonElement>('[data-action="intelligence"]'));
  const analyticsButtons = Array.from(shell.querySelectorAll<HTMLButtonElement>('[data-action="analytics"]'));
  const measureButtons = Array.from(shell.querySelectorAll<HTMLButtonElement>('[data-action="measure"]'));
  const measureHud = role<HTMLElement>('measure-hud');
  const commandLayer = role<HTMLElement>('command-layer');
  const commandInput = role<HTMLInputElement>('command-input');
  const commandResults = role<HTMLElement>('command-results');
  const watchCount = role<HTMLElement>('watch-count');
  const watchHeadingCount = role<HTMLElement>('watch-heading-count');
  const watchList = role<HTMLElement>('watch-list');
  const eventsEl = role<HTMLOListElement>('events');
  const spotlight = role<HTMLElement>('spotlight');
  const detailActions = document.querySelector<HTMLElement>('#panel-detail .detail-actions');
  const detailWatch = document.createElement('button');
  detailWatch.className = 'detail-watch';
  detailWatch.type = 'button';
  detailWatch.setAttribute('aria-label', 'Add selected aircraft to watchlist');
  detailWatch.title = 'Add to watchlist';
  detailWatch.textContent = '☆';
  detailActions?.prepend(detailWatch);

  function toast(message: string): void {
    const item = document.createElement('div');
    item.className = 'ops-toast';
    item.textContent = message;
    role<HTMLElement>('toasts').append(item);
    requestAnimationFrame(() => item.classList.add('visible'));
    window.setTimeout(() => {
      item.classList.remove('visible');
      window.setTimeout(() => item.remove(), 220);
    }, 2600);
  }

  function setDrawer(open: boolean): void {
    drawer.hidden = !open;
    document.body.classList.toggle('mc-open', open);
    for (const button of intelButtons) button.setAttribute('aria-pressed', String(open));
    if (open) drawer.querySelector<HTMLButtonElement>('.mc-close')?.focus({ preventScroll: true });
  }

  function toggleDrawer(): void {
    setDrawer(drawer.hidden);
  }

  function openAnalytics(): void {
    setDrawer(false);
    setCommands(false);
    options.onOpenAnalytics?.();
  }

  function pushEvent(tone: EventTone, title: string, detail: string, hex: string | null): void {
    events.unshift({ id: ++eventId, at: Date.now(), tone, title, detail, hex });
    if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
  }

  function renderEvents(): void {
    if (events.length === 0) {
      eventsEl.innerHTML = '<li class="mc-empty">New contacts and notable changes will appear here.</li>';
      return;
    }
    eventsEl.innerHTML = events.map((event) => `
      <li class="${event.tone}" data-hex="${event.hex ?? ''}">
        <i></i><div><strong>${escapeHtml(event.title)}</strong><span>${escapeHtml(event.detail)}</span></div><time>${relativeTime(event.at)}</time>
      </li>`).join('');
  }

  function renderWatchlist(snapshot: ReadonlyMap<string, Aircraft>): void {
    watchCount.textContent = String(watchlist.size);
    watchCount.hidden = watchlist.size === 0;
    watchHeadingCount.textContent = `${watchlist.size} saved`;
    if (watchlist.size === 0) {
      watchList.innerHTML = '<div class="mc-empty">Select an aircraft and use ☆ to keep it here across visits.</div>';
      return;
    }
    watchList.innerHTML = [...watchlist].map((hex) => {
      const a = snapshot.get(hex);
      if (!a) {
        return `<button type="button" class="mc-watch-row offline" data-watch-hex="${hex}"><i></i><span><strong>${hex.toUpperCase()}</strong><small>off scope</small></span><b>—</b></button>`;
      }
      return `<button type="button" class="mc-watch-row" data-watch-hex="${hex}"><i></i><span><strong>${escapeHtml(ident(a))}</strong><small>${escapeHtml(a.typeCode ?? a.registration ?? a.hex.toUpperCase())}</small></span><b>${fmtDistance(distanceFromHomeNm(a.lat, a.lon))}</b></button>`;
    }).join('');
  }

  function syncDetailWatch(): void {
    const watched = selectedHex !== null && watchlist.has(selectedHex);
    detailWatch.textContent = watched ? '★' : '☆';
    detailWatch.classList.toggle('active', watched);
    detailWatch.disabled = selectedHex === null;
    detailWatch.title = watched ? 'Remove from watchlist' : 'Add to watchlist';
    detailWatch.setAttribute('aria-label', detailWatch.title);
  }

  function toggleWatch(hex: string | null): void {
    if (!hex) {
      toast('Select an aircraft first');
      return;
    }
    const a = store.snapshot.get(hex);
    if (watchlist.has(hex)) {
      watchlist.delete(hex);
      toast(`${a ? ident(a) : hex.toUpperCase()} removed from watchlist`);
    } else {
      watchlist.add(hex);
      toast(`${a ? ident(a) : hex.toUpperCase()} added to watchlist`);
    }
    saveWatchlist(watchlist);
    renderWatchlist(store.snapshot);
    syncDetailWatch();
  }

  function setMeasuring(active: boolean): void {
    measuring = active;
    if (active) {
      // If the user already has a target selected, make it point A. This
      // turns the common flow into one action: select an aircraft, choose
      // Measure, then click the comparison target.
      measureA = selectedHex && store.snapshot.has(selectedHex) ? selectedHex : null;
      measureB = null;
      measureHud.hidden = false;
      if (measureA) {
        const first = store.snapshot.get(measureA);
        measureHud.innerHTML = `<span>First: ${escapeHtml(first ? ident(first) : measureA.toUpperCase())}</span><strong>Select the second aircraft</strong><button type="button" data-action="cancel-measure">Cancel</button>`;
        toast('Choose the comparison aircraft');
      } else {
        measureHud.innerHTML = '<span>Separation tool</span><strong>Select the first aircraft</strong><button type="button" data-action="cancel-measure">Cancel</button>';
        toast('Select two aircraft to measure separation');
      }
    } else if (!measureA || !measureB) {
      measureHud.hidden = true;
    }
    for (const button of measureButtons) button.setAttribute('aria-pressed', String(active));
    document.body.classList.toggle('measuring', active);
  }

  function renderMeasurement(snapshot: ReadonlyMap<string, Aircraft>): void {
    const empty = role<HTMLElement>('measure-empty');
    const resultEl = role<HTMLElement>('measure-result');
    if (!measureA || !measureB) {
      empty.hidden = false;
      resultEl.hidden = true;
      return;
    }
    const a = snapshot.get(measureA);
    const b = snapshot.get(measureB);
    if (!a || !b) {
      empty.hidden = false;
      empty.textContent = 'One measured aircraft has left scope. Start a new measurement.';
      resultEl.hidden = true;
      return;
    }
    const s = calculateSeparation(a, b);
    const closing = s.closingKt >= 0 ? `${Math.round(s.closingKt)} kt closing` : `${Math.round(Math.abs(s.closingKt))} kt opening`;
    const cpa = s.cpaNm !== null && s.cpaMinutes !== null
      ? `${s.cpaNm.toFixed(1)} NM in ${Math.round(s.cpaMinutes)} min`
      : 'steady geometry';
    const markup = `
      <div class="mc-measure-pair"><span>${escapeHtml(ident(a))}</span><i>↔</i><span>${escapeHtml(ident(b))}</span></div>
      <div class="mc-measure-grid">
        <div><span>Horizontal</span><strong>${s.rangeNm.toFixed(1)} NM</strong></div>
        <div><span>Vertical</span><strong>${Math.round(s.verticalFt).toLocaleString()} ft</strong></div>
        <div><span>Relative motion</span><strong>${closing}</strong></div>
        <div><span>Closest approach</span><strong>${cpa}</strong></div>
      </div>
      <small>${String(Math.round(s.bearingDeg)).padStart(3, '0')}° from ${escapeHtml(ident(a))} to ${escapeHtml(ident(b))}</small>`;
    empty.hidden = true;
    resultEl.hidden = false;
    resultEl.innerHTML = markup;
    measureHud.hidden = false;
    measureHud.innerHTML = `<span>${escapeHtml(ident(a))} ↔ ${escapeHtml(ident(b))}</span><strong>${s.rangeNm.toFixed(1)} NM · ${Math.round(s.verticalFt).toLocaleString()} ft · ${closing}</strong><button type="button" data-action="clear-measure">Clear</button>`;
  }

  function acceptMeasurementSelection(hex: string): void {
    if (!measuring) return;
    if (!measureA) {
      measureA = hex;
      const a = store.snapshot.get(hex);
      measureHud.innerHTML = `<span>First: ${escapeHtml(a ? ident(a) : hex.toUpperCase())}</span><strong>Select the second aircraft</strong><button type="button" data-action="cancel-measure">Cancel</button>`;
      return;
    }
    if (hex === measureA) {
      toast('Choose a different second aircraft');
      return;
    }
    measureB = hex;
    measuring = false;
    for (const button of measureButtons) button.setAttribute('aria-pressed', 'false');
    document.body.classList.remove('measuring');
    renderMeasurement(store.snapshot);
    setDrawer(true);
  }

  function renderSpotlight(snapshot: ReadonlyMap<string, Aircraft>): void {
    let candidate: Aircraft | null = null;
    for (const a of snapshot.values()) {
      if (!candidate || spotlightScore(a) > spotlightScore(candidate)) candidate = a;
    }
    if (!candidate) {
      spotlight.innerHTML = '<span class="mc-overline">Contact spotlight</span><h3>Waiting for live traffic</h3><p>The most notable return will surface here automatically.</p>';
      return;
    }
    const reasons: string[] = [];
    if (candidate.emergency) reasons.push(candidate.emergency);
    if (candidate.specialInterest) reasons.push('special interest');
    if (candidate.military) reasons.push('military');
    if (candidate.privacyIcao || candidate.ladd) reasons.push('privacy limited');
    if (reasons.length === 0) {
      if ((candidate.verticalRateFpm ?? 0) > 500) reasons.push('fastest climb');
      else if ((candidate.verticalRateFpm ?? 0) < -500) reasons.push('fastest descent');
      else reasons.push('edge of coverage');
    }
    const distance = distanceFromHomeNm(candidate.lat, candidate.lon);
    const watched = watchlist.has(candidate.hex);
    spotlight.innerHTML = `
      <div class="mc-spotlight-top"><span class="mc-overline">Contact spotlight</span><span>${escapeHtml(reasons.join(' · '))}</span></div>
      <button type="button" class="mc-spotlight-contact" data-spotlight-hex="${candidate.hex}">
        <span><strong>${escapeHtml(ident(candidate))}</strong><small>${escapeHtml(candidate.registration ?? candidate.hex.toUpperCase())} · ${escapeHtml(candidate.typeCode ?? 'unknown type')}</small></span>
        <b>View in 3D <i>→</i></b>
      </button>
      <div class="mc-spotlight-data">
        <span><small>Altitude</small><strong>${fmtAltitude(candidate.altFt)}</strong></span>
        <span><small>Speed</small><strong>${fmtSpeed(candidate.groundSpeedKt)}</strong></span>
        <span><small>Range</small><strong>${fmtDistance(distance)}</strong></span>
        <button type="button" data-watch-hex="${candidate.hex}">${watched ? '★ Watching' : '☆ Watch'}</button>
      </div>`;
  }

  function renderAnalytics(snapshot: ReadonlyMap<string, Aircraft>): void {
    const aircraft = [...snapshot.values()];
    let airborne = 0;
    let ground = 0;
    let climbing = 0;
    let descending = 0;
    let special = 0;
    let furthest = 0;
    let furthestAircraft: Aircraft | null = null;
    const bands = [0, 0, 0, 0, 0, 0];
    const sectors = [0, 0, 0, 0, 0, 0, 0, 0];
    const sectorNames = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const bandNames = ['Ground', '<10k', '10–20k', '20–30k', '30–40k', '40k+'];

    for (const a of aircraft) {
      if (a.onGround) ground++;
      else airborne++;
      if ((a.verticalRateFpm ?? 0) >= 300) climbing++;
      if ((a.verticalRateFpm ?? 0) <= -300) descending++;
      if (a.military || a.specialInterest || a.emergency) special++;
      const range = distanceFromHomeNm(a.lat, a.lon);
      if (range > furthest) {
        furthest = range;
        furthestAircraft = a;
      }
      bands[classifyAltitudeBand(a.altFt, a.onGround)]!++;
      const sector = Math.round(bearingFromHome(a) / 45) % 8;
      sectors[sector]!++;
    }

    role<HTMLElement>('glance-air').textContent = String(airborne);
    role<HTMLElement>('glance-movement').textContent = String(climbing + descending);
    role<HTMLElement>('glance-range').textContent = furthest > 0 ? fmtDistance(furthest) : '—';
    role<HTMLElement>('metric-total').textContent = String(aircraft.length);
    role<HTMLElement>('metric-total-note').textContent = `${airborne} airborne · ${ground} ground`;
    role<HTMLElement>('metric-vertical').textContent = String(climbing + descending);
    role<HTMLElement>('metric-vertical-note').textContent = `${climbing} climb · ${descending} descend`;
    role<HTMLElement>('metric-special').textContent = String(special);
    role<HTMLElement>('metric-range').textContent = furthest > 0 ? fmtDistance(furthest) : '—';
    role<HTMLElement>('metric-range-note').textContent = furthestAircraft ? ident(furthestAircraft) : 'furthest position';

    const maxBand = Math.max(1, ...bands);
    const peakBandIndex = bands.indexOf(Math.max(...bands));
    role<HTMLElement>('peak-band').textContent = aircraft.length > 0 ? `${bandNames[peakBandIndex]} busiest` : '—';
    role<HTMLElement>('altitude-bars').innerHTML = bands.map((count, index) => `
      <div><span><b>${bandNames[index]}</b><i>${count}</i></span><em><i style="width:${(count / maxBand) * 100}%"></i></em></div>`).join('');

    const maxSector = Math.max(1, ...sectors);
    const busySectorIndex = sectors.indexOf(Math.max(...sectors));
    role<HTMLElement>('busy-sector').textContent = aircraft.length > 0 ? `${sectorNames[busySectorIndex]} busiest` : '—';
    role<HTMLElement>('sectors').innerHTML = sectors.map((count, index) => `
      <div style="--load:${count / maxSector}"><i></i><strong>${sectorNames[index]}</strong><span>${count}</span></div>`).join('');

    renderSpotlight(snapshot);
    renderWatchlist(snapshot);
    renderMeasurement(snapshot);
  }

  function deriveEvents(snapshot: ReadonlyMap<string, Aircraft>): void {
    if (!initialized) {
      previous = new Map(snapshot);
      initialized = true;
      pushEvent('info', 'Scope connected', `${snapshot.size} contacts acquired`, null);
      return;
    }
    for (const [hex, a] of snapshot) {
      const before = previous.get(hex);
      if (!before) {
        if (a.emergency) pushEvent('alert', 'Emergency contact acquired', detailIdent(a), hex);
        else if (a.military) pushEvent('notable', 'Military contact entered scope', detailIdent(a), hex);
        else if (watchlist.has(hex)) pushEvent('notable', 'Watched aircraft on scope', detailIdent(a), hex);
        else pushEvent('info', 'Contact acquired', detailIdent(a), hex);
        continue;
      }
      if (!before.emergency && a.emergency) {
        pushEvent('alert', 'Emergency state detected', `${ident(a)} · ${a.emergency}`, hex);
      }
      if (!before.military && a.military) {
        pushEvent('notable', 'Military flag detected', detailIdent(a), hex);
      }
      const previousRange = distanceFromHomeNm(before.lat, before.lon);
      const range = distanceFromHomeNm(a.lat, a.lon);
      if (previousRange > 5 && range <= 5 && !a.onGround) {
        pushEvent('notable', 'Close pass', `${ident(a)} entered the 5 NM ring`, hex);
      }
    }
    for (const [hex, a] of previous) {
      if (!snapshot.has(hex) && (watchlist.has(hex) || a.emergency || a.military || a.specialInterest)) {
        pushEvent('info', 'Notable contact left scope', detailIdent(a), hex);
      }
    }
    previous = new Map(snapshot);
  }

  function onSnapshot(snapshot: ReadonlyMap<string, Aircraft>): void {
    deriveEvents(snapshot);
    renderAnalytics(snapshot);
    renderEvents();
  }

  const commands: Command[] = [
    { id: 'intelligence', title: 'Open airspace intelligence', group: 'Workspace', shortcut: 'I', run: () => setDrawer(true) },
    { id: 'analytics', title: 'Open operations analytics', group: 'Workspace', shortcut: 'A', run: openAnalytics },
    { id: 'targets', title: 'Open aircraft targets', group: 'Workspace', shortcut: '/', run: () => document.getElementById('panel-toggle')?.click() },
    { id: 'search', title: 'Search aircraft', group: 'Workspace', shortcut: '/', run: () => document.getElementById('panel-search')?.focus() },
    { id: 'measure', title: 'Measure two-aircraft separation', group: 'Tools', shortcut: 'M', run: () => setMeasuring(true) },
    { id: 'watch', title: 'Watch selected aircraft', group: 'Tools', shortcut: 'W', run: () => toggleWatch(selectedHex) },
    { id: 'live', title: 'Return to live traffic', group: 'Time', run: () => document.getElementById('tc-mode-live')?.click() },
    { id: 'history', title: 'Open historical replay', group: 'Time', run: () => document.getElementById('tc-mode-hist')?.click() },
    { id: 'overview', title: 'Camera: overview', group: 'Camera', shortcut: '1', run: () => runCamera('overview') },
    { id: 'plan', title: 'Camera: plan view', group: 'Camera', shortcut: '2', run: () => runCamera('top') },
    { id: 'horizon', title: 'Camera: horizon view', group: 'Camera', shortcut: '3', run: () => runCamera('horizon') },
    { id: 'target', title: 'Camera: selected target', group: 'Camera', shortcut: '4', run: () => runCamera('selected') },
    { id: 'orbit', title: 'Camera: toggle cinematic orbit', group: 'Camera', shortcut: '5', run: () => runCamera('cinematic') },
    { id: 'rings', title: 'Toggle range rings', group: 'Display', run: () => updateSettings({ rangeRings: !getSettings().rangeRings }) },
    { id: 'labels', title: 'Toggle aircraft labels', group: 'Display', run: () => updateSettings({ aircraftLabels: !getSettings().aircraftLabels }) },
    { id: 'lines', title: 'Toggle altitude lines', group: 'Display', run: () => updateSettings({ altitudeLines: !getSettings().altitudeLines }) },
    { id: 'fullscreen', title: 'Toggle fullscreen', group: 'Display', shortcut: 'F', run: () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen();
    } },
    { id: 'share', title: 'Copy shareable view link', group: 'Share', run: () => document.getElementById('share-btn')?.click() },
  ];
  let commandMatches: Command[] = commands;
  let commandIndex = 0;

  function renderCommands(query = ''): void {
    const normalized = query.trim().toLowerCase();
    commandMatches = commands.filter((command) => `${command.title} ${command.group}`.toLowerCase().includes(normalized));
    commandIndex = Math.min(commandIndex, Math.max(0, commandMatches.length - 1));
    commandResults.innerHTML = commandMatches.length === 0
      ? '<div class="command-empty">No matching command</div>'
      : commandMatches.map((command, index) => `
        <button type="button" data-command="${command.id}" class="${index === commandIndex ? 'active' : ''}">
          <span><small>${escapeHtml(command.group)}</small><strong>${escapeHtml(command.title)}</strong></span>${command.shortcut ? `<kbd>${escapeHtml(command.shortcut)}</kbd>` : '<i>↵</i>'}
        </button>`).join('');
    commandResults.querySelector<HTMLElement>('.active')?.scrollIntoView({ block: 'nearest' });
  }

  function setCommands(open: boolean): void {
    commandLayer.hidden = !open;
    document.body.classList.toggle('commands-open', open);
    if (open) {
      commandInput.value = '';
      commandIndex = 0;
      renderCommands();
      window.setTimeout(() => commandInput.focus(), 0);
    }
  }

  function executeCommand(id: string): void {
    const command = commands.find((item) => item.id === id);
    if (!command) return;
    setCommands(false);
    command.run();
  }

  function runCamera(preset: CameraPreset): void {
    cinematic = options.onCameraPreset(preset);
    for (const button of shell.querySelectorAll<HTMLButtonElement>('[data-camera]')) {
      const isActive = button.dataset.camera === preset && (preset !== 'cinematic' || cinematic);
      button.classList.toggle('active', isActive);
      button.setAttribute('aria-pressed', String(isActive));
    }
    if (preset === 'selected' && !selectedHex) toast('Select an aircraft first');
  }

  shell.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const actionButton = target.closest<HTMLElement>('[data-action]');
    const action = actionButton?.dataset.action;
    if (action === 'home') options.onRecenter();
    else if (action === 'intelligence') toggleDrawer();
    else if (action === 'analytics') openAnalytics();
    else if (action === 'close-intelligence') setDrawer(false);
    else if (action === 'measure') setMeasuring(true);
    else if (action === 'watch') {
      setDrawer(true);
      role<HTMLElement>('watch-list').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (action === 'commands') setCommands(true);
    else if (action === 'close-commands') setCommands(false);
    else if (action === 'cancel-measure' || action === 'clear-measure') {
      measureA = null;
      measureB = null;
      setMeasuring(false);
      renderMeasurement(store.snapshot);
    }

    const cameraButton = target.closest<HTMLButtonElement>('[data-camera]');
    if (cameraButton?.dataset.camera) runCamera(cameraButton.dataset.camera as CameraPreset);

    const spotlightButton = target.closest<HTMLButtonElement>('[data-spotlight-hex]');
    if (spotlightButton?.dataset.spotlightHex) options.onSelect(spotlightButton.dataset.spotlightHex);

    const watchButton = target.closest<HTMLButtonElement>('[data-watch-hex]');
    if (watchButton?.dataset.watchHex) {
      if (watchButton.classList.contains('mc-watch-row')) {
        if (store.snapshot.has(watchButton.dataset.watchHex)) options.onSelect(watchButton.dataset.watchHex);
        else toast('That aircraft is currently off scope');
      } else {
        toggleWatch(watchButton.dataset.watchHex);
      }
    }

    const eventRow = target.closest<HTMLElement>('.mc-events li[data-hex]');
    if (eventRow?.dataset.hex && store.snapshot.has(eventRow.dataset.hex)) options.onSelect(eventRow.dataset.hex);

    const commandButton = target.closest<HTMLButtonElement>('[data-command]');
    if (commandButton?.dataset.command) executeCommand(commandButton.dataset.command);
  });

  detailWatch.addEventListener('click', () => toggleWatch(selectedHex));
  commandInput.addEventListener('input', () => {
    commandIndex = 0;
    renderCommands(commandInput.value);
  });
  commandInput.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      commandIndex = Math.min(commandMatches.length - 1, commandIndex + 1);
      renderCommands(commandInput.value);
      event.preventDefault();
    } else if (event.key === 'ArrowUp') {
      commandIndex = Math.max(0, commandIndex - 1);
      renderCommands(commandInput.value);
      event.preventDefault();
    } else if (event.key === 'Enter') {
      const command = commandMatches[commandIndex];
      if (command) executeCommand(command.id);
      event.preventDefault();
    }
  });

  document.addEventListener('keydown', (event) => {
    const tag = (event.target as HTMLElement | null)?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      setCommands(commandLayer.hidden);
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      if (!commandLayer.hidden) setCommands(false);
      else if (measuring) setMeasuring(false);
      else if (!drawer.hidden) setDrawer(false);
      return;
    }
    if (typing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === '?') setCommands(true);
    else if (event.key.toLowerCase() === 'i') setDrawer(true);
    else if (event.key.toLowerCase() === 'a') openAnalytics();
    else if (event.key.toLowerCase() === 'm') setMeasuring(true);
    else if (event.key.toLowerCase() === 'f') commands.find((command) => command.id === 'fullscreen')?.run();
    else if (['1', '2', '3', '4', '5'].includes(event.key)) {
      const presets: CameraPreset[] = ['overview', 'top', 'horizon', 'selected', 'cinematic'];
      const preset = presets[Number(event.key) - 1];
      if (preset) runCamera(preset);
    }
  });

  store.subscribe(onSnapshot);
  onSnapshot(store.snapshot);
  syncDetailWatch();

  return {
    setSelection(hex) {
      selectedHex = hex;
      syncDetailWatch();
      if (hex) acceptMeasurementSelection(hex);
    },
    setAnalyticsActive(active) {
      for (const button of analyticsButtons) {
        button.setAttribute('aria-pressed', String(active));
        button.setAttribute('aria-label', `${active ? 'Close' : 'Open'} operations analytics`);
      }
    },
    toggle: toggleDrawer,
  };
}
