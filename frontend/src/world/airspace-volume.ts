import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  RingGeometry,
} from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { ALT_EXAGGERATION, RANGE_NM } from '../core/config';
import { getSettings, subscribeSettings } from '../core/settings';
import { getTheme, subscribeTheme } from '../core/theme';

const FT_PER_NM = 6076.12;
const HOOP_SEGMENTS = 112;
const GATE_RADIUS_FACTOR = 0.88;
const BAND_RADIUS = 100;
const tempObject = new Object3D();

export const AIRSPACE_ALTITUDE_LEVELS_FT = [10_000, 20_000, 30_000, 40_000, 50_000] as const;

export interface AirspaceVolumeController {
  update(nowMs: number): void;
  dispose(): void;
}

/** Same vertical conversion used by core/coords.ts, exported for QA. */
export function altitudeFtToWorldY(altitudeFt: number): number {
  return (altitudeFt / FT_PER_NM) * ALT_EXAGGERATION;
}

/**
 * Optional spatial scaffold for reading altitude and bearing at a glance.
 * It is deliberately geometry-light: the entire cage is one line draw call,
 * and the five translucent altitude bands are one instanced draw call.
 */
export function createAirspaceVolume(xrRoot: Group): AirspaceVolumeController {
  const root = new Group();
  root.name = 'airspace-volume';
  xrRoot.add(root);

  const resources: Array<{ dispose(): void }> = [];
  const labelElements: HTMLElement[] = [];
  const initialTheme = getTheme().tokens;

  const scaffoldGeometry = new BufferGeometry();
  scaffoldGeometry.setAttribute(
    'position',
    new BufferAttribute(buildAirspaceScaffoldPositions(RANGE_NM), 3),
  );
  resources.push(scaffoldGeometry);
  const scaffoldMaterial = new LineBasicMaterial({
    color: new Color(initialTheme.three.rangeRingMinor),
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  resources.push(scaffoldMaterial);
  const scaffoldLines = new LineSegments(scaffoldGeometry, scaffoldMaterial);
  scaffoldLines.name = 'altitude-hoops-and-cardinal-gates';
  scaffoldLines.renderOrder = 3;
  root.add(scaffoldLines);

  const bandGeometry = new RingGeometry(BAND_RADIUS - 2.4, BAND_RADIUS + 2.4, 128);
  const bandMaterial = new MeshBasicMaterial({
    color: new Color(initialTheme.three.rangeRingMajor),
    transparent: true,
    opacity: 0.045,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
  });
  resources.push(bandGeometry, bandMaterial);
  const altitudeBands = new InstancedMesh(
    bandGeometry,
    bandMaterial,
    AIRSPACE_ALTITUDE_LEVELS_FT.length,
  );
  altitudeBands.name = 'altitude-bands';
  altitudeBands.frustumCulled = false;
  altitudeBands.renderOrder = 2;
  AIRSPACE_ALTITUDE_LEVELS_FT.forEach((altitudeFt, index) => {
    tempObject.position.set(0, altitudeFtToWorldY(altitudeFt), 0);
    tempObject.rotation.set(-Math.PI / 2, 0, 0);
    tempObject.scale.setScalar(1);
    tempObject.updateMatrix();
    altitudeBands.setMatrixAt(index, tempObject.matrix);
  });
  altitudeBands.instanceMatrix.needsUpdate = true;
  root.add(altitudeBands);

  const gateRadius = RANGE_NM * GATE_RADIUS_FACTOR;
  for (const altitudeFt of AIRSPACE_ALTITUDE_LEVELS_FT) {
    const element = document.createElement('div');
    element.className = 'axis-label range airspace-altitude-label';
    element.textContent = `FL${Math.round(altitudeFt / 100)}`;
    element.setAttribute('aria-label', `${altitudeFt.toLocaleString()} feet altitude band`);
    const label = new CSS2DObject(element);
    label.position.set(-gateRadius - 5, altitudeFtToWorldY(altitudeFt) + 1.5, 0);
    root.add(label);
    labelElements.push(element);
  }

  const radar = createRadarVolume(initialTheme.three.homeMarker, initialTheme.three.rangeRingMajor);
  root.add(radar.root);
  for (const resource of radar.resources) resources.push(resource);

  const applySettings = (): void => {
    const settings = getSettings();
    scaffoldLines.visible = settings.airspaceVolume;
    altitudeBands.visible = settings.airspaceVolume;
    for (const child of root.children) {
      if (child instanceof CSS2DObject) child.visible = settings.airspaceVolume;
    }
    radar.root.visible = settings.radarSweep;
  };
  const unsubSettings = subscribeSettings(applySettings);
  const unsubTheme = subscribeTheme((theme) => {
    scaffoldMaterial.color.set(theme.three.rangeRingMinor);
    bandMaterial.color.set(theme.three.rangeRingMajor);
    radar.sweepMaterial.color.set(theme.three.rangeRingMajor);
    radar.beaconMaterial.color.set(theme.three.homeMarker);
    for (const material of radar.pulseMaterials) material.color.set(theme.three.rangeRingMajor);
  });

  function update(nowMs: number): void {
    if (!radar.root.visible) return;
    const seconds = nowMs / 1_000;
    radar.sweep.rotation.y = -(seconds * 0.34) % (Math.PI * 2);
    radar.beacon.scale.y = 0.92 + Math.sin(seconds * 3.4) * 0.08;
    for (let index = 0; index < radar.pulses.length; index++) {
      const phase = ((seconds * 0.19 + index / radar.pulses.length) % 1 + 1) % 1;
      const scale = 4 + phase * 34;
      radar.pulses[index]!.scale.set(scale, scale, scale);
      radar.pulseMaterials[index]!.opacity = (1 - phase) ** 1.8 * 0.25;
    }
  }

  function dispose(): void {
    unsubSettings();
    unsubTheme();
    xrRoot.remove(root);
    for (const element of labelElements) element.remove();
    for (const resource of resources) resource.dispose();
  }

  applySettings();
  update(Date.now());
  return { update, dispose };
}

interface RadarVolume {
  root: Group;
  sweep: Mesh;
  beacon: Group;
  pulses: Mesh[];
  sweepMaterial: MeshBasicMaterial;
  beaconMaterial: MeshBasicMaterial;
  pulseMaterials: MeshBasicMaterial[];
  resources: Array<{ dispose(): void }>;
}

function createRadarVolume(beaconColor: string, sweepColor: string): RadarVolume {
  const root = new Group();
  root.name = 'receiver-scope-volume';
  const resources: Array<{ dispose(): void }> = [];

  const sweepGeometry = createSweepGeometry(RANGE_NM * 0.98, Math.PI / 10, 28);
  const sweepMaterial = new MeshBasicMaterial({
    color: new Color(sweepColor),
    transparent: true,
    opacity: 0.11,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
  });
  resources.push(sweepGeometry, sweepMaterial);
  const sweep = new Mesh(sweepGeometry, sweepMaterial);
  sweep.name = 'radar-sweep';
  sweep.renderOrder = 1;
  root.add(sweep);

  const beacon = new Group();
  beacon.name = 'receiver-beacon';
  const beaconMaterial = new MeshBasicMaterial({
    color: new Color(beaconColor),
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  resources.push(beaconMaterial);
  const towerHidden = Boolean(
    (window as { TOWER_CONFIG?: { hidden?: boolean } }).TOWER_CONFIG?.hidden,
  );
  if (!towerHidden) {
    const mastGeometry = new CylinderGeometry(0.22, 0.48, 9, 12);
    const beaconGeometry = new ConeGeometry(1.25, 2.8, 18);
    resources.push(mastGeometry, beaconGeometry);
    const mast = new Mesh(mastGeometry, beaconMaterial);
    mast.position.y = 4.5;
    const light = new Mesh(beaconGeometry, beaconMaterial);
    light.position.y = 10.2;
    beacon.add(mast, light);
  }
  root.add(beacon);

  const pulseGeometry = new RingGeometry(0.92, 1.08, 72);
  resources.push(pulseGeometry);
  const pulses: Mesh[] = [];
  const pulseMaterials: MeshBasicMaterial[] = [];
  for (let index = 0; index < 3; index++) {
    const material = new MeshBasicMaterial({
      color: new Color(sweepColor),
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
      side: DoubleSide,
      blending: AdditiveBlending,
    });
    resources.push(material);
    pulseMaterials.push(material);
    const pulse = new Mesh(pulseGeometry, material);
    pulse.rotation.x = -Math.PI / 2;
    pulse.position.y = 0.16;
    pulse.renderOrder = 2;
    pulses.push(pulse);
    root.add(pulse);
  }

  return {
    root,
    sweep,
    beacon,
    pulses,
    sweepMaterial,
    beaconMaterial,
    pulseMaterials,
    resources,
  };
}

function createSweepGeometry(radius: number, widthRadians: number, segments: number): BufferGeometry {
  const positions: number[] = [];
  const start = -widthRadians / 2;
  for (let index = 0; index < segments; index++) {
    const a = start + (index / segments) * widthRadians;
    const b = start + ((index + 1) / segments) * widthRadians;
    positions.push(
      0, 0.12, 0,
      Math.sin(a) * radius, 0.12, -Math.cos(a) * radius,
      Math.sin(b) * radius, 0.12, -Math.cos(b) * radius,
    );
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  return geometry;
}

/** Pure geometry builder kept exported so the altitude-scale contract is testable. */
export function buildAirspaceScaffoldPositions(rangeNm: number): Float32Array {
  const positions: number[] = [];
  const gateRadius = rangeNm * GATE_RADIUS_FACTOR;
  const maxY = altitudeFtToWorldY(AIRSPACE_ALTITUDE_LEVELS_FT.at(-1)!);

  for (const altitudeFt of AIRSPACE_ALTITUDE_LEVELS_FT) {
    const y = altitudeFtToWorldY(altitudeFt);
    pushRing(positions, gateRadius, y, HOOP_SEGMENTS);
    pushRing(positions, BAND_RADIUS, y, Math.round(HOOP_SEGMENTS * 0.72));
    // Short cardinal spokes tie the inner band to the outer hoop without
    // filling the whole scene with a dense wire grid.
    for (let cardinal = 0; cardinal < 4; cardinal++) {
      const angle = cardinal * Math.PI / 2;
      pushLine(
        positions,
        Math.sin(angle) * BAND_RADIUS,
        y,
        -Math.cos(angle) * BAND_RADIUS,
        Math.sin(angle) * gateRadius,
        y,
        -Math.cos(angle) * gateRadius,
      );
    }
  }

  // Four unmistakable cardinal gates. Each has paired pylons and a crossbar
  // at every flight-level hoop, making altitude legible from oblique cameras.
  for (let cardinal = 0; cardinal < 4; cardinal++) {
    const angle = cardinal * Math.PI / 2;
    const radialX = Math.sin(angle);
    const radialZ = -Math.cos(angle);
    const tangentX = Math.cos(angle);
    const tangentZ = Math.sin(angle);
    const halfWidth = 9;
    const leftX = radialX * gateRadius - tangentX * halfWidth;
    const leftZ = radialZ * gateRadius - tangentZ * halfWidth;
    const rightX = radialX * gateRadius + tangentX * halfWidth;
    const rightZ = radialZ * gateRadius + tangentZ * halfWidth;
    pushLine(positions, leftX, 0, leftZ, leftX, maxY, leftZ);
    pushLine(positions, rightX, 0, rightZ, rightX, maxY, rightZ);
    for (const altitudeFt of AIRSPACE_ALTITUDE_LEVELS_FT) {
      const y = altitudeFtToWorldY(altitudeFt);
      pushLine(positions, leftX, y, leftZ, rightX, y, rightZ);
    }
  }

  // Diagonal pylons complete the cylindrical read while staying subtler than
  // the cardinal gates.
  for (let diagonal = 0; diagonal < 4; diagonal++) {
    const angle = Math.PI / 4 + diagonal * Math.PI / 2;
    const x = Math.sin(angle) * gateRadius;
    const z = -Math.cos(angle) * gateRadius;
    pushLine(positions, x, 0, z, x, maxY, z);
  }

  return new Float32Array(positions);
}

function pushRing(target: number[], radius: number, y: number, segments: number): void {
  for (let index = 0; index < segments; index++) {
    const a = (index / segments) * Math.PI * 2;
    const b = ((index + 1) / segments) * Math.PI * 2;
    pushLine(
      target,
      Math.sin(a) * radius,
      y,
      -Math.cos(a) * radius,
      Math.sin(b) * radius,
      y,
      -Math.cos(b) * radius,
    );
  }
}

function pushLine(
  target: number[],
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): void {
  target.push(ax, ay, az, bx, by, bz);
}
