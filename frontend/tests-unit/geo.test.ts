import { describe, expect, it } from 'vitest';
import {
  normalizeDeltaDeg,
  projectRelativeTarget,
  relativeTarget,
} from '../src/core/geo';

const closeTo = (actual: number, expected: number, precision = 1): void => {
  expect(actual).toBeGreaterThan(expected - precision);
  expect(actual).toBeLessThan(expected + precision);
};

describe('relativeTarget', () => {
  it('maps a target due north to bearing 0', () => {
    const rel = relativeTarget(
      { lat: 0, lon: 0, altFt: 0 },
      { lat: 1, lon: 0, altFt: 0 },
    );
    closeTo(rel.bearingDeg, 0, 0.1);
    closeTo(rel.distanceNm, 60, 0.2);
  });

  it('maps a target due east to bearing 90', () => {
    const rel = relativeTarget(
      { lat: 0, lon: 0, altFt: 0 },
      { lat: 0, lon: 1, altFt: 0 },
    );
    closeTo(rel.bearingDeg, 90, 0.1);
    closeTo(rel.distanceNm, 60, 0.2);
  });

  it('computes positive elevation for higher targets', () => {
    const rel = relativeTarget(
      { lat: 0, lon: 0, altFt: 1000 },
      { lat: 0.1, lon: 0, altFt: 7080 },
    );
    expect(rel.deltaAltFt).toBe(6080);
    expect(rel.elevationDeg).toBeGreaterThan(8);
    expect(rel.elevationDeg).toBeLessThan(10);
  });
});

describe('projectRelativeTarget', () => {
  it('centres a target aligned with heading and pitch', () => {
    const p = projectRelativeTarget({
      bearingDeg: 90,
      elevationDeg: 12,
      headingDeg: 90,
      pitchDeg: 12,
      viewportWidth: 1000,
      viewportHeight: 500,
      horizontalFovDeg: 60,
      verticalFovDeg: 40,
    });
    expect(p.visible).toBe(true);
    expect(p.x).toBe(500);
    expect(p.y).toBe(250);
  });

  it('moves targets left/right by heading delta', () => {
    const p = projectRelativeTarget({
      bearingDeg: 120,
      elevationDeg: 0,
      headingDeg: 90,
      pitchDeg: 0,
      viewportWidth: 600,
      viewportHeight: 400,
      horizontalFovDeg: 60,
      verticalFovDeg: 40,
    });
    expect(p.visible).toBe(true);
    expect(p.x).toBe(600);
  });

  it('marks targets outside the camera field of view invisible', () => {
    const p = projectRelativeTarget({
      bearingDeg: 0,
      elevationDeg: 0,
      headingDeg: 90,
      pitchDeg: 0,
      viewportWidth: 600,
      viewportHeight: 400,
      horizontalFovDeg: 60,
      verticalFovDeg: 40,
    });
    expect(p.visible).toBe(false);
    expect(p.yawDeltaDeg).toBe(-90);
  });
});

describe('normalizeDeltaDeg', () => {
  it('wraps angular differences to the shortest signed delta', () => {
    expect(normalizeDeltaDeg(370)).toBe(10);
    expect(normalizeDeltaDeg(-370)).toBe(-10);
    expect(normalizeDeltaDeg(181)).toBe(-179);
  });
});

