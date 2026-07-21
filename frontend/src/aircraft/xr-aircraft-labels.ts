import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  LinearFilter,
  Line,
  LineBasicMaterial,
  Object3D,
  PerspectiveCamera,
  Sprite,
  SpriteMaterial,
  Vector3,
} from 'three';
import { altitudeColorStyleCached } from '../core/altitude-color';
import { getSettings } from '../core/settings';
import { getTheme, subscribeTheme, type ThemeTokens } from '../core/theme';
import type { Aircraft } from '../core/types';

// Compact WebXR-native labels for every visible aircraft. The normal
// aircraft labels are CSS2D DOM nodes, which do not composite into a
// WebXR headset/phone AR session. Canvas-backed Sprites keep the text in
// the actual Three.js scene so it appears above the floor-placed model.
const LABEL_W_NM = 5.5;
const LABEL_H_NM = 1.6;
const LABEL_HEIGHT_OFFSET_NM = 1.4;
const CANVAS_W = 384;
const CANVAS_H = 128;
const MAX_XR_LABELS = 80;
const MIN_XR_LABELS = 14;

interface Candidate {
  aircraft: Aircraft;
  position: Vector3;
  distanceSq: number;
}

interface LabelEntry {
  sprite: Sprite;
  ctx: CanvasRenderingContext2D;
  texture: CanvasTexture;
  material: SpriteMaterial;
  leader: Line;
  leaderMaterial: LineBasicMaterial;
  leaderPositions: BufferAttribute;
  lastKey: string;
}

export class XrAircraftLabels {
  private readonly entries = new Map<string, LabelEntry>();
  private readonly visibleHexes = new Set<string>();
  private readonly candidates: Candidate[] = [];
  private readonly tmpCameraWorld = new Vector3();
  private readonly tmpCameraLocal = new Vector3();
  private readonly unsubscribeTheme: () => void;

  constructor(private readonly parent: Object3D) {
    this.unsubscribeTheme = subscribeTheme(() => {
      for (const entry of this.entries.values()) entry.lastKey = '';
    });
  }

  update(
    aircraft: Iterable<Aircraft>,
    positionOf: (hex: string) => Vector3 | null,
    camera: PerspectiveCamera,
    selectedHex: string | null,
  ): void {
    this.visibleHexes.clear();
    this.candidates.length = 0;

    camera.getWorldPosition(this.tmpCameraWorld);
    this.tmpCameraLocal.copy(this.tmpCameraWorld);
    this.parent.worldToLocal(this.tmpCameraLocal);

    const selected = selectedHex?.toLowerCase() ?? null;
    const density = getSettings().labelDensity;
    const maxLabels = Math.round(MAX_XR_LABELS - (density / 100) * (MAX_XR_LABELS - MIN_XR_LABELS));
    const minSeparation = 3.5 + density * 0.085;
    for (const a of aircraft) {
      const hex = a.hex.toLowerCase();
      // The selected aircraft already gets the larger detail billboard.
      if (selected && hex === selected) continue;
      const pos = positionOf(hex);
      if (!pos) continue;
      this.candidates.push({
        aircraft: a,
        position: pos,
        distanceSq: pos.distanceToSquared(this.tmpCameraLocal),
      });
    }

    this.candidates.sort((a, b) => a.distanceSq - b.distanceSq);
    const accepted: Vector3[] = [];
    for (let i = 0; i < this.candidates.length && this.visibleHexes.size < maxLabels; i++) {
      const candidate = this.candidates[i]!;
      if (isCrowded(candidate.position, accepted, minSeparation)) continue;
      const hex = candidate.aircraft.hex.toLowerCase();
      const entry = this.getEntry(hex);
      this.updateEntry(entry, candidate.aircraft, candidate.position);
      this.visibleHexes.add(hex);
      accepted.push(candidate.position);
    }

    for (const [hex, entry] of this.entries) {
      if (!this.visibleHexes.has(hex)) {
        entry.sprite.visible = false;
        entry.leader.visible = false;
      }
    }
  }

  hideAll(): void {
    for (const entry of this.entries.values()) {
      entry.sprite.visible = false;
      entry.leader.visible = false;
    }
  }

  dispose(): void {
    this.unsubscribeTheme();
    for (const entry of this.entries.values()) {
      entry.sprite.parent?.remove(entry.sprite);
      entry.leader.parent?.remove(entry.leader);
      entry.leader.geometry.dispose();
      entry.leaderMaterial.dispose();
      entry.material.dispose();
      entry.texture.dispose();
    }
    this.entries.clear();
  }

  private getEntry(hex: string): LabelEntry {
    const existing = this.entries.get(hex);
    if (existing) return existing;

    const canvas = document.createElement('canvas');
    canvas.width = CANVAS_W;
    canvas.height = CANVAS_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('XrAircraftLabels: 2d context unavailable');

    const texture = new CanvasTexture(canvas);
    texture.minFilter = LinearFilter;
    texture.magFilter = LinearFilter;

    const material = new SpriteMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      depthTest: true,
    });
    const sprite = new Sprite(material);
    sprite.name = 'xr-aircraft-label';
    sprite.center.set(0.5, 0);
    sprite.scale.set(LABEL_W_NM, LABEL_H_NM, 1);
    sprite.renderOrder = 6;
    sprite.visible = false;
    this.parent.add(sprite);

    const leaderGeometry = new BufferGeometry();
    const leaderPositions = new BufferAttribute(new Float32Array(6), 3);
    leaderGeometry.setAttribute('position', leaderPositions);
    const leaderMaterial = new LineBasicMaterial({
      color: 0x4cc8ff,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      depthTest: true,
    });
    const leader = new Line(leaderGeometry, leaderMaterial);
    leader.name = 'xr-aircraft-label-leader';
    leader.frustumCulled = false;
    leader.renderOrder = 5;
    leader.visible = false;
    this.parent.add(leader);

    const entry = {
      sprite,
      ctx,
      texture,
      material,
      leader,
      leaderMaterial,
      leaderPositions,
      lastKey: '',
    };
    this.entries.set(hex, entry);
    return entry;
  }

  private updateEntry(entry: LabelEntry, aircraft: Aircraft, position: Vector3): void {
    const theme = getTheme();
    const key = labelKey(aircraft, theme.selection, theme.name);
    if (key !== entry.lastKey) {
      drawLabel(entry, aircraft, theme.tokens);
      entry.lastKey = key;
    }

    entry.sprite.position.copy(position);
    entry.sprite.position.y += LABEL_HEIGHT_OFFSET_NM;
    entry.sprite.visible = true;

    const positions = entry.leaderPositions.array as Float32Array;
    positions[0] = position.x;
    positions[1] = position.y + 0.25;
    positions[2] = position.z;
    positions[3] = entry.sprite.position.x;
    positions[4] = entry.sprite.position.y;
    positions[5] = entry.sprite.position.z;
    entry.leaderPositions.needsUpdate = true;
    entry.leaderMaterial.color.set(altitudeColorStyleCached(
      aircraft.altFt,
      aircraft.military,
      aircraft.onGround,
    ));
    entry.leader.visible = true;
  }
}

function isCrowded(position: Vector3, accepted: Vector3[], minSeparation: number): boolean {
  const minSq = minSeparation * minSeparation;
  for (const other of accepted) {
    const dx = position.x - other.x;
    const dz = position.z - other.z;
    if (dx * dx + dz * dz < minSq) return true;
  }
  return false;
}

function labelKey(a: Aircraft, themeSelection: string, themeName: string): string {
  return [
    themeSelection,
    themeName,
    a.hex,
    a.callsign ?? '',
    a.registration ?? '',
    a.typeCode ?? '',
    a.altFt,
    a.onGround ? 'g' : 'a',
    a.groundSpeedKt ?? '',
    a.trackDeg ?? '',
    a.military ? 'm' : '',
    a.emergency ?? '',
  ].join('|');
}

function drawLabel(entry: LabelEntry, a: Aircraft, theme: ThemeTokens): void {
  const ctx = entry.ctx;
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

  const accent = a.emergency
    ? theme.emergency
    : altitudeColorStyleCached(a.altFt, a.military, a.onGround);

  ctx.fillStyle = withAlpha(theme.panelBase, 0.9);
  roundRect(ctx, 8, 8, CANVAS_W - 16, CANVAS_H - 16, 14);
  ctx.fill();
  ctx.strokeStyle = withAlpha(accent, 0.78);
  ctx.lineWidth = 3;
  roundRect(ctx, 8, 8, CANVAS_W - 16, CANVAS_H - 16, 14);
  ctx.stroke();

  ctx.textBaseline = 'top';
  ctx.shadowColor = theme.textShadowStrong;
  ctx.shadowBlur = 8;

  const headline = a.callsign?.trim() || a.registration || a.hex.toUpperCase();
  ctx.fillStyle = accent;
  ctx.font = 'bold 34px ui-monospace, "JetBrains Mono", Menlo, monospace';
  fitText(ctx, headline, 28, 22, CANVAS_W - 56);

  const alt = a.onGround ? 'GND' : `${Math.round(a.altFt).toLocaleString()} ft`;
  const speed = a.groundSpeedKt !== null ? `${Math.round(a.groundSpeedKt)} kt` : '-- kt';
  const heading = a.trackDeg !== null ? `${Math.round(a.trackDeg)} deg` : '-- deg';
  ctx.fillStyle = theme.fg;
  ctx.font = '24px ui-monospace, "JetBrains Mono", Menlo, monospace';
  fitText(ctx, `${alt}  ${speed}  ${heading}`, 28, 62, CANVAS_W - 56);

  const subParts: string[] = [];
  if (a.callsign && a.registration) subParts.push(a.registration);
  if (a.typeCode) subParts.push(a.typeCode);
  if (a.military) subParts.push('MIL');
  if (a.emergency) subParts.push(a.emergency.toUpperCase());
  if (subParts.length) {
    ctx.fillStyle = a.emergency ? theme.emergency : theme.fgSoft;
    ctx.font = '20px ui-monospace, "JetBrains Mono", Menlo, monospace';
    fitText(ctx, subParts.join(' · '), 28, 92, CANVAS_W - 56);
  }

  ctx.shadowBlur = 0;
  entry.texture.needsUpdate = true;
}

function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
): void {
  if (ctx.measureText(text).width <= maxWidth) {
    ctx.fillText(text, x, y);
    return;
  }
  let clipped = text;
  while (clipped.length > 1 && ctx.measureText(`${clipped}...`).width > maxWidth) {
    clipped = clipped.slice(0, -1);
  }
  ctx.fillText(`${clipped}...`, x, y);
}

function withAlpha(color: string, alpha: number): string {
  if (color.startsWith('#') && color.length === 7) {
    const r = parseInt(color.slice(1, 3), 16);
    const g = parseInt(color.slice(3, 5), 16);
    const b = parseInt(color.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  const nums = color.match(/[\d.]+/g);
  if (nums && nums.length >= 3) {
    return `rgba(${nums[0]}, ${nums[1]}, ${nums[2]}, ${alpha})`;
  }
  return color;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
