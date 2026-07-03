import type { Aircraft } from '../core/types';
import {
  getPhoneArState,
  getPhoneArStream,
  nudgePhoneArHeading,
  resetPhoneArHeading,
  stopPhoneAr,
  subscribePhoneAr,
} from '../core/phone-ar';
import { projectRelativeTarget, relativeTarget } from '../core/geo';
import { altitudeColorStyleCached } from '../core/altitude-color';
import { getTheme, subscribeTheme } from '../core/theme';

export interface PhoneArOverlay {
  update(now?: number): void;
  destroy(): void;
}

interface PhoneArOverlayOptions {
  getAircraft(): Iterable<Aircraft>;
  onSelect(hex: string | null): void;
}

interface TargetElements {
  button: HTMLButtonElement;
  ident: HTMLSpanElement;
  meta: HTMLSpanElement;
}

const UPDATE_INTERVAL_MS = 180;
const MAX_TARGETS = 80;
const MAX_DISTANCE_NM = 250;

export function mountPhoneArOverlay(opts: PhoneArOverlayOptions): PhoneArOverlay {
  const video = document.createElement('video');
  video.id = 'phone-ar-video';
  video.className = 'phone-ar-video';
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.hidden = true;

  const root = document.createElement('div');
  root.id = 'phone-ar-overlay';
  root.className = 'phone-ar-overlay';
  root.hidden = true;

  const reticle = document.createElement('div');
  reticle.className = 'phone-ar-reticle';
  reticle.setAttribute('aria-hidden', 'true');

  const targetLayer = document.createElement('div');
  targetLayer.className = 'phone-ar-target-layer';

  const topbar = document.createElement('div');
  topbar.className = 'phone-ar-topbar';
  const status = document.createElement('div');
  status.className = 'phone-ar-status';
  const controls = document.createElement('div');
  controls.className = 'phone-ar-controls';

  const left = makeControl('−5', 'Nudge AR heading left');
  left.addEventListener('click', () => nudgePhoneArHeading(-5));
  const reset = makeControl('0', 'Reset AR heading offset');
  reset.addEventListener('click', () => resetPhoneArHeading());
  const right = makeControl('+5', 'Nudge AR heading right');
  right.addEventListener('click', () => nudgePhoneArHeading(5));
  const exit = makeControl('Exit', 'Exit phone AR');
  exit.classList.add('phone-ar-exit');
  exit.addEventListener('click', () => stopPhoneAr());
  controls.append(left, reset, right, exit);
  topbar.append(status, controls);

  root.append(reticle, targetLayer, topbar);
  document.body.prepend(video);
  document.body.appendChild(root);

  const targets = new Map<string, TargetElements>();
  let lastRender = 0;

  function syncState(): void {
    const state = getPhoneArState();
    const visible = state.active || state.starting;
    video.hidden = !visible;
    root.hidden = !visible;
    root.dataset.ready =
      state.active && state.location && state.headingDeg !== null && state.pitchDeg !== null
        ? 'true'
        : 'false';
    const stream = getPhoneArStream();
    if (video.srcObject !== stream) video.srcObject = stream;
    status.textContent = statusText();
    if (!visible) clearTargets();
  }

  function statusText(): string {
    const state = getPhoneArState();
    if (state.starting) return 'starting camera';
    if (state.lastError && !state.active) return state.lastError;
    if (!state.location) return 'gps pending';
    if (state.headingDeg === null || state.pitchDeg === null) return 'compass pending';
    const offset = Math.round(normalizedOffsetLabel(state.headingOffsetDeg));
    const accuracy = state.location.accuracyM !== null ? ` · ±${Math.round(state.location.accuracyM)}m` : '';
    return offset === 0 ? `phone ar${accuracy}` : `phone ar · ${offset > 0 ? '+' : ''}${offset}°${accuracy}`;
  }

  function update(now = performance.now()): void {
    const state = getPhoneArState();
    if (!state.active) return;
    if (now - lastRender < UPDATE_INTERVAL_MS) return;
    lastRender = now;
    status.textContent = statusText();
    if (!state.location || state.headingDeg === null || state.pitchDeg === null) {
      clearTargets();
      return;
    }

    const visible: Array<{
      aircraft: Aircraft;
      x: number;
      y: number;
      distanceNm: number;
      elevationDeg: number;
    }> = [];
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    for (const aircraft of opts.getAircraft()) {
      const rel = relativeTarget(state.location, {
        lat: aircraft.lat,
        lon: aircraft.lon,
        altFt: aircraft.altFt,
      });
      if (rel.distanceNm > MAX_DISTANCE_NM) continue;
      const projection = projectRelativeTarget({
        bearingDeg: rel.bearingDeg,
        elevationDeg: rel.elevationDeg,
        headingDeg: state.headingDeg,
        pitchDeg: state.pitchDeg,
        viewportWidth,
        viewportHeight,
      });
      if (!projection.visible) continue;
      visible.push({
        aircraft,
        x: projection.x,
        y: projection.y,
        distanceNm: rel.distanceNm,
        elevationDeg: rel.elevationDeg,
      });
    }

    visible.sort((a, b) => a.distanceNm - b.distanceNm);
    const keep = new Set<string>();
    for (const item of visible.slice(0, MAX_TARGETS)) {
      keep.add(item.aircraft.hex);
      const els = ensureTarget(item.aircraft.hex);
      els.button.style.left = `${item.x.toFixed(1)}px`;
      els.button.style.top = `${item.y.toFixed(1)}px`;
      els.button.style.setProperty(
        '--target-color',
        altitudeColorStyleCached(item.aircraft.altFt, item.aircraft.military, item.aircraft.onGround),
      );
      els.ident.textContent =
        item.aircraft.callsign ??
        item.aircraft.registration ??
        item.aircraft.hex.toUpperCase();
      els.meta.textContent =
        `${Math.round(item.aircraft.altFt).toLocaleString()} ft · ` +
        `${item.distanceNm.toFixed(item.distanceNm < 10 ? 1 : 0)} NM · ` +
        `${item.elevationDeg.toFixed(0)}°`;
    }

    for (const [hex, els] of targets) {
      if (keep.has(hex)) continue;
      els.button.remove();
      targets.delete(hex);
    }
  }

  function ensureTarget(hex: string): TargetElements {
    const existing = targets.get(hex);
    if (existing) return existing;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'phone-ar-target';
    button.addEventListener('click', () => opts.onSelect(hex));

    const dot = document.createElement('span');
    dot.className = 'phone-ar-target-dot';
    const text = document.createElement('span');
    text.className = 'phone-ar-target-text';
    const ident = document.createElement('span');
    ident.className = 'phone-ar-target-ident';
    const meta = document.createElement('span');
    meta.className = 'phone-ar-target-meta';
    text.append(ident, meta);
    button.append(dot, text);
    targetLayer.appendChild(button);
    const els = { button, ident, meta };
    targets.set(hex, els);
    return els;
  }

  function clearTargets(): void {
    for (const els of targets.values()) els.button.remove();
    targets.clear();
  }

  const unsubPhoneAr = subscribePhoneAr(syncState);
  const unsubTheme = subscribeTheme(() => {
    root.dataset.theme = getTheme().selection;
  });
  root.dataset.theme = getTheme().selection;
  syncState();

  return {
    update,
    destroy(): void {
      unsubPhoneAr();
      unsubTheme();
      clearTargets();
      video.remove();
      root.remove();
    },
  };
}

function makeControl(text: string, label: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = text;
  btn.setAttribute('aria-label', label);
  return btn;
}

function normalizedOffsetLabel(deg: number): number {
  const normalized = ((deg + 180) % 360) - 180;
  return normalized === -180 ? 180 : normalized;
}

