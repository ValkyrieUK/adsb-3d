import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  LinearFilter,
  Line,
  LineBasicMaterial,
  Object3D,
  Sprite,
  SpriteMaterial,
  Vector3,
} from 'three';
import type { Aircraft } from '../core/types';
import { toScene } from '../core/coords';
import { altitudeColorStyleCached } from '../core/altitude-color';
import { getTheme, subscribeTheme, type ThemeTokens } from '../core/theme';

// Phase 2 world-space replacement for the DOM detail panel — a Sprite
// with a canvas-backed texture that hovers above the currently selected
// aircraft while the user is in VR. The reconciler's selection ring
// still highlights the cone; this just gives readable text without
// needing the page DOM to composite over the XR canvas.
//
// Lives inside xrRoot so the billboard scales with the airspace (at the
// Phase 2 tabletop default scale of 0.01, a 6×3 NM sprite renders as
// roughly 6×3 cm in front of the user — comfortable reading size).
//
// Text is redrawn whenever the underlying Aircraft fields change.
// Position is updated each frame from main.ts (where the reconciler
// already calls positionOf).

// Sprite size in NM units (xrRoot scales these). 6 NM wide × 3 NM tall
// works out to roughly the size of a credit card at the tabletop scale.
const BILLBOARD_W_NM = 6;
const BILLBOARD_H_NM = 3;
// Float the billboard this far above the aircraft cone (NM). At
// tabletop scale = ~2.5 cm clearance — visually distinct from the cone.
const BILLBOARD_HEIGHT_OFFSET_NM = 2.5;

// Canvas resolution. Bigger = sharper text in VR; cheap because we
// only redraw on data change, not per frame.
const CANVAS_W = 512;
const CANVAS_H = 256;

export class XrBillboard {
  private readonly sprite: Sprite;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: CanvasTexture;
  private readonly material: SpriteMaterial;
  private readonly leader: Line;
  private readonly leaderMaterial: LineBasicMaterial;
  private readonly leaderPositions: BufferAttribute;
  private readonly unsubscribeTheme: () => void;
  private current: Aircraft | null = null;
  private lastKey = '';

  constructor(parent: Object3D) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = CANVAS_W;
    this.canvas.height = CANVAS_H;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('XrBillboard: 2d context unavailable');
    this.ctx = ctx;

    this.texture = new CanvasTexture(this.canvas);
    // Sprite textures benefit from linear minification in VR; default
    // mipmap filter is fine but the sprite is also small in screen
    // space so a slightly cheaper LinearFilter keeps text crisp.
    this.texture.minFilter = LinearFilter;
    this.texture.magFilter = LinearFilter;

    this.material = new SpriteMaterial({
      map: this.texture,
      transparent: true,
      depthWrite: false,
      depthTest: true,
    });
    this.sprite = new Sprite(this.material);
    this.sprite.scale.set(BILLBOARD_W_NM, BILLBOARD_H_NM, 1);
    this.sprite.renderOrder = 7; // above selection / emergency rings
    this.sprite.visible = false;
    this.sprite.name = 'xr-billboard';
    parent.add(this.sprite);

    const leaderGeometry = new BufferGeometry();
    this.leaderPositions = new BufferAttribute(new Float32Array(6), 3);
    leaderGeometry.setAttribute('position', this.leaderPositions);
    this.leaderMaterial = new LineBasicMaterial({
      color: 0x4cc8ff,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      depthTest: true,
    });
    this.leader = new Line(leaderGeometry, this.leaderMaterial);
    this.leader.name = 'xr-selected-aircraft-leader';
    this.leader.frustumCulled = false;
    this.leader.renderOrder = 6;
    this.leader.visible = false;
    parent.add(this.leader);

    this.unsubscribeTheme = subscribeTheme((tokens) => {
      if (this.current) this.draw(this.current, tokens);
    });
  }

  /**
   * Refresh the billboard for the given aircraft. Pass null to hide it
   * (e.g. on deselect or session end). Position is the aircraft's scene
   * position from reconciler.positionOf(); the billboard sits above it.
   */
  update(aircraft: Aircraft | null, scenePos: Vector3 | null): void {
    if (!aircraft || !scenePos) {
      this.sprite.visible = false;
      this.leader.visible = false;
      this.current = null;
      this.lastKey = '';
      return;
    }
    // Only repaint the canvas when the user-visible fields actually
    // change (avoids a per-frame allocation churn while the aircraft is
    // just moving across the sky).
    const nextKey = billboardKey(aircraft);
    if (nextKey !== this.lastKey) {
      this.draw(aircraft, getTheme().tokens);
      this.current = aircraft;
      this.lastKey = nextKey;
    }

    this.sprite.position.copy(scenePos);
    this.sprite.position.y += BILLBOARD_HEIGHT_OFFSET_NM;
    this.sprite.visible = true;

    const positions = this.leaderPositions.array as Float32Array;
    positions[0] = scenePos.x;
    positions[1] = scenePos.y + 0.35;
    positions[2] = scenePos.z;
    positions[3] = this.sprite.position.x;
    positions[4] = this.sprite.position.y;
    positions[5] = this.sprite.position.z;
    this.leaderPositions.needsUpdate = true;
    this.leaderMaterial.color.set(altitudeColorStyleCached(
      aircraft.altFt,
      aircraft.military,
      aircraft.onGround,
    ));
    this.leader.visible = true;
  }

  /** Hide the billboard without changing the cached aircraft. */
  hide(): void {
    this.sprite.visible = false;
    this.leader.visible = false;
  }

  private draw(a: Aircraft, theme: ThemeTokens): void {
    const ctx = this.ctx;
    const t = theme;
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

    const accent = a.emergency
      ? t.emergency
      : altitudeColorStyleCached(a.altFt, a.military, a.onGround);

    // Background — themed panel with a thin altitude/emergency border.
    ctx.fillStyle = withAlpha(t.panelBase, 0.92);
    roundRect(ctx, 8, 8, CANVAS_W - 16, CANVAS_H - 16, 16);
    ctx.fill();
    ctx.strokeStyle = withAlpha(accent, 0.72);
    ctx.lineWidth = 3;
    roundRect(ctx, 8, 8, CANVAS_W - 16, CANVAS_H - 16, 16);
    ctx.stroke();

    // Callsign (or hex fallback) — large.
    ctx.fillStyle = accent;
    ctx.font = 'bold 58px ui-monospace, "JetBrains Mono", Menlo, monospace';
    ctx.textBaseline = 'top';
    const headline = a.callsign?.trim() || a.registration || a.hex.toUpperCase();
    fitText(ctx, headline, 32, 22, CANVAS_W - 64);

    // Sub-line under headline: type code / registration / military badge.
    const subParts: string[] = [];
    if (a.callsign && a.registration) subParts.push(a.registration);
    if (a.typeCode) subParts.push(a.typeCode);
    if (a.military) subParts.push('MIL');
    if (a.operator) subParts.push(a.operator);
    if (subParts.length) {
      ctx.fillStyle = t.fgSoft;
      ctx.font = '22px ui-monospace, "JetBrains Mono", Menlo, monospace';
      fitText(ctx, subParts.join(' · '), 32, 90, CANVAS_W - 64);
    }

    // Telemetry row — altitude, speed, heading.
    ctx.font = '30px ui-monospace, "JetBrains Mono", Menlo, monospace';
    ctx.fillStyle = t.fg;
    const altStr = a.onGround ? 'GND' : `${a.altFt.toLocaleString()} ft`;
    const spdStr = a.groundSpeedKt !== null ? `${Math.round(a.groundSpeedKt)} kt` : '—';
    const hdgStr = a.trackDeg !== null ? `${Math.round(a.trackDeg)}°` : '—';
    fitText(ctx, `${altStr}   ${spdStr}   ${hdgStr}`, 32, 132, CANVAS_W - 64);

    const details: string[] = [];
    if (a.verticalRateFpm !== null) details.push(`${Math.round(a.verticalRateFpm)} fpm`);
    if (a.squawk) details.push(`sq ${a.squawk}`);
    if (a.apAltMcpFt !== null) details.push(`MCP ${a.apAltMcpFt.toLocaleString()}`);
    if (a.apModes?.length) details.push(a.apModes.slice(0, 3).join('/'));
    if (details.length) {
      ctx.fillStyle = t.fgSoft;
      ctx.font = '22px ui-monospace, "JetBrains Mono", Menlo, monospace';
      fitText(ctx, details.join(' · '), 32, 176, CANVAS_W - 64);
    }

    // Emergency badge — visually distinct.
    if (a.emergency) {
      ctx.fillStyle = t.emergency;
      ctx.font = 'bold 24px ui-monospace, monospace';
      fitText(ctx, `! ${a.emergency.toUpperCase()}`, 32, 212, CANVAS_W - 64);
    }

    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.unsubscribeTheme();
    this.sprite.parent?.remove(this.sprite);
    this.leader.parent?.remove(this.leader);
    this.leader.geometry.dispose();
    this.leaderMaterial.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}

function billboardKey(a: Aircraft): string {
  return [
    a.hex,
    a.callsign ?? '',
    a.registration ?? '',
    a.typeCode ?? '',
    a.operator ?? '',
    a.altFt,
    a.onGround ? 'g' : 'a',
    a.groundSpeedKt ?? '',
    a.trackDeg ?? '',
    a.verticalRateFpm ?? '',
    a.squawk ?? '',
    a.emergency ?? '',
    a.apAltMcpFt ?? '',
    a.apModes?.join('/') ?? '',
    a.military ? 'm' : '',
  ].join('|');
}

// ── small drawing helpers ──────────────────────────────────────────────

/** Convert a hex color (#rrggbb) to rgba(..., alpha). Tolerates any
 *  prefix on the input — used because theme tokens are already a mix of
 *  hex and rgba strings and we just need a translucent backdrop. */
function withAlpha(color: string, alpha: number): string {
  if (color.startsWith('#') && color.length === 7) {
    const r = parseInt(color.slice(1, 3), 16);
    const g = parseInt(color.slice(3, 5), 16);
    const b = parseInt(color.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  // rgba(...) / rgb(...) already — drop into a fresh rgba() with the
  // requested alpha. Cheap parse: just numbers.
  const nums = color.match(/[\d.]+/g);
  if (nums && nums.length >= 3) {
    return `rgba(${nums[0]}, ${nums[1]}, ${nums[2]}, ${alpha})`;
  }
  return color;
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

// Re-exported here so main.ts can compute the billboard's sceneRoot
// position from the aircraft store without importing coords directly
// (one less import line at the call site).
export { toScene };
