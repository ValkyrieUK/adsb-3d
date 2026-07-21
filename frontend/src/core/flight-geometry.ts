import type { Aircraft } from './types';

export interface SeparationResult {
  rangeNm: number;
  verticalFt: number;
  closingKt: number;
  cpaNm: number | null;
  cpaMinutes: number | null;
  bearingDeg: number;
}

const DEG = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function greatCircleNm(a: Aircraft, b: Aircraft): number {
  const lat1 = a.lat * DEG;
  const lat2 = b.lat * DEG;
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 3440.065 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

function bearingBetween(a: Aircraft, b: Aircraft): number {
  const lat1 = a.lat * DEG;
  const lat2 = b.lat * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2)
    - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
}

export function calculateSeparation(a: Aircraft, b: Aircraft): SeparationResult {
  const meanLat = ((a.lat + b.lat) / 2) * DEG;
  const rx = (b.lon - a.lon) * 60 * Math.cos(meanLat);
  const ry = (b.lat - a.lat) * 60;
  const rangeNm = Math.hypot(rx, ry);

  const velocity = (aircraft: Aircraft): { x: number; y: number } => {
    const speed = aircraft.groundSpeedKt ?? 0;
    const track = (aircraft.trackDeg ?? 0) * DEG;
    return { x: Math.sin(track) * speed, y: Math.cos(track) * speed };
  };
  const va = velocity(a);
  const vb = velocity(b);
  const vx = vb.x - va.x;
  const vy = vb.y - va.y;
  const dot = rx * vx + ry * vy;
  const closingKt = rangeNm > 0 ? -dot / rangeNm : 0;
  const speedSq = vx * vx + vy * vy;
  const cpaHours = speedSq > 1 ? Math.max(0, -dot / speedSq) : null;
  const cpaNm = cpaHours === null
    ? null
    : Math.hypot(rx + vx * cpaHours, ry + vy * cpaHours);

  return {
    rangeNm: greatCircleNm(a, b),
    verticalFt: Math.abs(a.altFt - b.altFt),
    closingKt,
    cpaNm,
    cpaMinutes: cpaHours === null ? null : cpaHours * 60,
    bearingDeg: bearingBetween(a, b),
  };
}

export function classifyAltitudeBand(altFt: number, onGround: boolean): number {
  if (onGround) return 0;
  if (altFt < 10_000) return 1;
  if (altFt < 20_000) return 2;
  if (altFt < 30_000) return 3;
  if (altFt < 40_000) return 4;
  return 5;
}
