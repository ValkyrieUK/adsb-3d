import type { Aircraft } from '../src/core/types';
import { calculateSeparation, classifyAltitudeBand } from '../src/core/flight-geometry';

function aircraft(patch: Partial<Aircraft>): Aircraft {
  return {
    hex: 'abc123',
    callsign: null,
    registration: null,
    typeCode: null,
    description: null,
    category: null,
    operator: null,
    lat: 0,
    lon: 0,
    altFt: 10_000,
    altFtKnown: true,
    onGround: false,
    groundSpeedKt: 0,
    trackDeg: 0,
    verticalRateFpm: 0,
    military: false,
    specialInterest: false,
    privacyIcao: false,
    ladd: false,
    squawk: null,
    emergency: null,
    apAltMcpFt: null,
    apAltFmsFt: null,
    apHeadingDeg: null,
    apQnhHpa: null,
    apModes: null,
    lastSeenMs: 0,
    lastUpdateMs: 0,
    ...patch,
  };
}

describe('mission control separation geometry', () => {
  it('calculates horizontal and vertical separation', () => {
    const a = aircraft({ lat: 51, lon: -2, altFt: 10_000 });
    const b = aircraft({ lat: 52, lon: -2, altFt: 14_000 });
    const result = calculateSeparation(a, b);

    expect(result.rangeNm).toBeCloseTo(60.04, 1);
    expect(result.verticalFt).toBe(4_000);
    expect(result.bearingDeg).toBeCloseTo(0, 2);
  });

  it('reports closing motion and a future closest approach', () => {
    const westbound = aircraft({ lon: 0, groundSpeedKt: 300, trackDeg: 90 });
    const eastbound = aircraft({ lon: 1, groundSpeedKt: 300, trackDeg: 270 });
    const result = calculateSeparation(westbound, eastbound);

    expect(result.closingKt).toBeGreaterThan(590);
    expect(result.cpaMinutes).not.toBeNull();
    expect(result.cpaMinutes!).toBeGreaterThan(5);
    expect(result.cpaNm).toBeCloseTo(0, 3);
  });
});

describe('mission control altitude bands', () => {
  it('keeps boundaries deterministic', () => {
    expect(classifyAltitudeBand(35_000, true)).toBe(0);
    expect(classifyAltitudeBand(9_999, false)).toBe(1);
    expect(classifyAltitudeBand(10_000, false)).toBe(2);
    expect(classifyAltitudeBand(20_000, false)).toBe(3);
    expect(classifyAltitudeBand(30_000, false)).toBe(4);
    expect(classifyAltitudeBand(40_000, false)).toBe(5);
  });
});
