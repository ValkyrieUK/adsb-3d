export interface GeoPoint {
  lat: number;
  lon: number;
  altFt: number;
}

export interface RelativeTarget {
  bearingDeg: number;
  elevationDeg: number;
  distanceNm: number;
  distanceM: number;
  deltaAltFt: number;
}

export interface ScreenProjection {
  x: number;
  y: number;
  visible: boolean;
  yawDeltaDeg: number;
  pitchDeltaDeg: number;
}

const EARTH_RADIUS_M = 6_371_008.8;
const M_PER_NM = 1852;
const FT_PER_M = 3.280839895;

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

export function normalizeDeltaDeg(deg: number): number {
  const normalized = normalizeDeg(deg + 180) - 180;
  return normalized === -180 ? 180 : normalized;
}

export function relativeTarget(viewer: GeoPoint, target: GeoPoint): RelativeTarget {
  const lat1 = degToRad(viewer.lat);
  const lat2 = degToRad(target.lat);
  const dLat = lat2 - lat1;
  const dLon = degToRad(target.lon - viewer.lon);

  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLon = Math.sin(dLon / 2);
  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(lat1) * Math.cos(lat2) * sinHalfLon * sinHalfLon;
  const distanceM = 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  const bearingDeg = normalizeDeg(radToDeg(Math.atan2(y, x)));

  const deltaAltFt = target.altFt - viewer.altFt;
  const deltaAltM = deltaAltFt / FT_PER_M;
  const elevationDeg = radToDeg(Math.atan2(deltaAltM, Math.max(distanceM, 1)));

  return {
    bearingDeg,
    elevationDeg,
    distanceNm: distanceM / M_PER_NM,
    distanceM,
    deltaAltFt,
  };
}

export function estimateVerticalFovDeg(
  horizontalFovDeg: number,
  viewportWidth: number,
  viewportHeight: number,
): number {
  if (viewportWidth <= 0 || viewportHeight <= 0) return 50;
  const aspectScaled = horizontalFovDeg * (viewportHeight / viewportWidth);
  return Math.max(35, Math.min(80, aspectScaled));
}

export function projectRelativeTarget(opts: {
  bearingDeg: number;
  elevationDeg: number;
  headingDeg: number;
  pitchDeg: number;
  viewportWidth: number;
  viewportHeight: number;
  horizontalFovDeg?: number;
  verticalFovDeg?: number;
}): ScreenProjection {
  const horizontalFovDeg = opts.horizontalFovDeg ?? 62;
  const verticalFovDeg =
    opts.verticalFovDeg ??
    estimateVerticalFovDeg(horizontalFovDeg, opts.viewportWidth, opts.viewportHeight);
  const yawDeltaDeg = normalizeDeltaDeg(opts.bearingDeg - opts.headingDeg);
  const pitchDeltaDeg = opts.elevationDeg - opts.pitchDeg;

  const x = opts.viewportWidth * (0.5 + yawDeltaDeg / horizontalFovDeg);
  const y = opts.viewportHeight * (0.5 - pitchDeltaDeg / verticalFovDeg);
  const visible =
    Math.abs(yawDeltaDeg) <= horizontalFovDeg / 2 &&
    Math.abs(pitchDeltaDeg) <= verticalFovDeg / 2;

  return { x, y, visible, yawDeltaDeg, pitchDeltaDeg };
}

