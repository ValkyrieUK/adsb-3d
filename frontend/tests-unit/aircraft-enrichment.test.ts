import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Aircraft } from '../src/core/types';
import {
  clearAircraftEnrichmentCache,
  configureAircraftEnrichmentApi,
  ensureAircraftEnrichment,
} from '../src/feed/aircraft-enrichment';

function aircraft(overrides: Partial<Aircraft> = {}): Aircraft {
  return {
    hex: '46b823',
    callsign: 'AEE3DW',
    registration: null,
    typeCode: null,
    description: null,
    category: null,
    operator: null,
    lat: 51,
    lon: -1,
    altFt: 30000,
    altFtKnown: true,
    onGround: false,
    groundSpeedKt: 420,
    trackDeg: 90,
    verticalRateFpm: null,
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
    ...overrides,
  };
}

describe('ADSBdb aircraft enrichment', () => {
  afterEach(() => {
    clearAircraftEnrichmentCache();
    configureAircraftEnrichmentApi('/api');
    vi.unstubAllGlobals();
  });

  it('fetches through the configured track-service API and caches the result', async () => {
    configureAircraftEnrichmentApi('/test-api');
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        hex: '46b823',
        callsign: 'AEE3DW',
        aircraft: {
          registration: 'SX-NAC',
          icao_type: 'A21N',
          type: 'A321 271NXSL',
          registered_owner: 'Aegean Airlines',
          source: 'adsbdb',
        },
        route: {
          callsign: 'AEE3DW',
          origin: 'ATH',
          destination: 'DUB',
          source: 'adsbdb',
        },
        source: 'adsbdb',
        enabled: true,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const first = await ensureAircraftEnrichment(aircraft());
    expect(fetchMock).toHaveBeenCalledWith('/test-api/aircraft/enrichment/46b823?callsign=AEE3DW');
    expect(first?.aircraft?.registration).toBe('SX-NAC');
    expect(first?.route?.origin).toBe('ATH');

    fetchMock.mockClear();
    const second = await ensureAircraftEnrichment(aircraft());
    expect(second).toBe(first);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
