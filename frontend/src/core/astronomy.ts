// Small solar-position helper. Good enough for a control-room sky:
// we only need a believable day/night cycle, not observatory-grade ephemerides.

export interface SolarState {
  altitudeDeg: number;
  azimuthDeg: number;
  daylight: number;
  twilight: number;
  phase: 'night' | 'dawn' | 'day';
}

const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;

export function computeSolarState(date: Date, latitudeDeg: number, longitudeDeg: number): SolarState {
  const dayOfYear = dayIndex(date);
  const minutes =
    date.getUTCHours() * 60 +
    date.getUTCMinutes() +
    date.getUTCSeconds() / 60 +
    date.getUTCMilliseconds() / 60000;
  const gamma = (2 * Math.PI / 365) * (dayOfYear - 1 + (minutes / 60 - 12) / 24);

  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const eqTime =
    229.18 *
    (
      0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma)
    );

  const timeOffset = eqTime + 4 * longitudeDeg;
  const trueSolarTime = (minutes + timeOffset + 1440) % 1440;
  const hourAngleDeg = trueSolarTime / 4 < 0 ? trueSolarTime / 4 + 180 : trueSolarTime / 4 - 180;
  const hourAngle = hourAngleDeg * RAD;
  const lat = latitudeDeg * RAD;

  const cosZenith =
    Math.sin(lat) * Math.sin(decl) +
    Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
  const zenith = Math.acos(clamp(cosZenith, -1, 1));
  const altitudeDeg = 90 - zenith * DEG;

  const azimuthRad = Math.atan2(
    Math.sin(hourAngle),
    Math.cos(hourAngle) * Math.sin(lat) - Math.tan(decl) * Math.cos(lat),
  );
  const azimuthDeg = (azimuthRad * DEG + 180 + 360) % 360;

  const daylight = clamp((altitudeDeg + 6) / 18, 0, 1);
  const twilight = clamp((altitudeDeg + 12) / 18, 0, 1);
  const phase = altitudeDeg >= 4 ? 'day' : altitudeDeg >= -6 ? 'dawn' : 'night';

  return { altitudeDeg, azimuthDeg, daylight, twilight, phase };
}

function dayIndex(date: Date): number {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const now = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.floor((now - start) / 86400000);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
