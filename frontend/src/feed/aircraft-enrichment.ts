import type { Aircraft } from '../core/types';

// ADSBdb aircraft + route enrichment, served through track-service so the
// browser never talks to the public API directly. The backend owns TTLs,
// circuit breaking, and the route-data "display only" rule.

export interface EnrichedAircraftInfo {
  registration: string | null;
  icao_type: string | null;
  type: string | null;
  manufacturer: string | null;
  registered_owner: string | null;
  registered_owner_operator_flag_code: string | null;
  registered_owner_country_name: string | null;
  registered_owner_country_iso_name: string | null;
  url_photo: string | null;
  url_photo_thumbnail: string | null;
  source: 'adsbdb';
}

export interface EnrichedRouteInfo {
  callsign: string | null;
  origin: string | null;
  destination: string | null;
  origin_name?: string | null;
  destination_name?: string | null;
  origin_icao?: string | null;
  destination_icao?: string | null;
  airline_name?: string | null;
  airline_icao?: string | null;
  airline_iata?: string | null;
  source: 'adsbdb';
}

export interface AircraftEnrichment {
  hex: string;
  callsign: string | null;
  aircraft: EnrichedAircraftInfo | null;
  route: EnrichedRouteInfo | null;
  source: 'adsbdb';
  enabled: boolean;
}

const cache = new Map<string, AircraftEnrichment | null>();
const inflight = new Map<string, Promise<AircraftEnrichment | null>>();
let apiBase = '/api';

export function configureAircraftEnrichmentApi(base: string): void {
  apiBase = base;
}

export function clearAircraftEnrichmentCache(): void {
  cache.clear();
  inflight.clear();
}

function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function keyFor(hex: string, callsign: string | null | undefined): string {
  return `${hex.toLowerCase()}|${(callsign ?? '').trim().toUpperCase()}`;
}

function normalizeAircraft(raw: unknown): EnrichedAircraftInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return {
    registration: clean(r.registration),
    icao_type: clean(r.icao_type),
    type: clean(r.type),
    manufacturer: clean(r.manufacturer),
    registered_owner: clean(r.registered_owner),
    registered_owner_operator_flag_code: clean(r.registered_owner_operator_flag_code),
    registered_owner_country_name: clean(r.registered_owner_country_name),
    registered_owner_country_iso_name: clean(r.registered_owner_country_iso_name),
    url_photo: clean(r.url_photo),
    url_photo_thumbnail: clean(r.url_photo_thumbnail),
    source: 'adsbdb',
  };
}

function normalizeRoute(raw: unknown): EnrichedRouteInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const origin = clean(r.origin);
  const destination = clean(r.destination);
  if (!origin || !destination) return null;
  return {
    callsign: clean(r.callsign),
    origin,
    destination,
    origin_name: clean(r.origin_name),
    destination_name: clean(r.destination_name),
    origin_icao: clean(r.origin_icao),
    destination_icao: clean(r.destination_icao),
    airline_name: clean(r.airline_name),
    airline_icao: clean(r.airline_icao),
    airline_iata: clean(r.airline_iata),
    source: 'adsbdb',
  };
}

function normalize(raw: unknown, hex: string, callsign: string | null): AircraftEnrichment | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const aircraft = normalizeAircraft(r.aircraft);
  const route = normalizeRoute(r.route);
  if (!aircraft && !route) return null;
  return {
    hex: clean(r.hex) ?? hex.toLowerCase(),
    callsign: clean(r.callsign) ?? callsign,
    aircraft,
    route,
    source: 'adsbdb',
    enabled: r.enabled !== false,
  };
}

export function getAircraftEnrichment(a: Aircraft): AircraftEnrichment | null | undefined {
  return cache.get(keyFor(a.hex, a.callsign));
}

export async function ensureAircraftEnrichment(a: Aircraft): Promise<AircraftEnrichment | null> {
  const key = keyFor(a.hex, a.callsign);
  const cached = cache.get(key);
  if (cached !== undefined) return Promise.resolve(cached);

  const existing = inflight.get(key);
  if (existing) return existing;

  const params = new URLSearchParams();
  if (a.callsign) params.set('callsign', a.callsign);
  const suffix = params.toString() ? `?${params.toString()}` : '';

  const promise = (async (): Promise<AircraftEnrichment | null> => {
    try {
      const res = await fetch(`${apiBase}/aircraft/enrichment/${encodeURIComponent(a.hex)}${suffix}`);
      if (!res.ok) return null;
      return normalize(await res.json(), a.hex, a.callsign);
    } catch {
      return null;
    }
  })();

  inflight.set(key, promise);
  const result = await promise;
  cache.set(key, result);
  inflight.delete(key);
  return result;
}
