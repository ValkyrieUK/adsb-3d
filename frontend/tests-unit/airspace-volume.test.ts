import { describe, expect, it, vi } from 'vitest';

// The pure geometry helpers only need these two constants. Mocking config
// keeps this node-only unit suite from booting the browser feed registry.
vi.mock('../src/core/config', () => ({
  ALT_EXAGGERATION: 12,
  RANGE_NM: 250,
}));
import {
  AIRSPACE_ALTITUDE_LEVELS_FT,
  altitudeFtToWorldY,
  buildAirspaceScaffoldPositions,
} from '../src/world/airspace-volume';

describe('airspace volume geometry', () => {
  it('uses the aircraft scene altitude scale for flight-level hoops', () => {
    expect(altitudeFtToWorldY(0)).toBe(0);
    expect(altitudeFtToWorldY(10_000)).toBeCloseTo(19.7495, 3);
    expect(altitudeFtToWorldY(50_000)).toBeCloseTo(98.747, 3);
  });

  it('builds complete line segments at every configured altitude', () => {
    const positions = buildAirspaceScaffoldPositions(250);
    expect(positions.length).toBeGreaterThan(5_000);
    expect(positions.length % 6).toBe(0);

    const yCoordinates = new Set<number>();
    for (let index = 1; index < positions.length; index += 3) {
      yCoordinates.add(Math.round(positions[index]! * 1_000));
    }
    for (const altitudeFt of AIRSPACE_ALTITUDE_LEVELS_FT) {
      expect(yCoordinates.has(Math.round(altitudeFtToWorldY(altitudeFt) * 1_000))).toBe(true);
    }
  });
});
