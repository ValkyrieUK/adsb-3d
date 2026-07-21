// Lightweight shared weather store. The frontend uses Open-Meteo's public
// forecast API so we can drive the atmospheric effects and dashboard from
// live conditions without wiring credentials through the app.

export interface WeatherState {
  loading: boolean;
  error: string | null;
  updatedAtMs: number | null;
  latitude: number | null;
  longitude: number | null;
  temperatureC: number | null;
  apparentTemperatureC: number | null;
  humidityPct: number | null;
  cloudCoverPct: number | null;
  precipitationMm: number | null;
  rainMm: number | null;
  snowfallCm: number | null;
  windSpeedKph: number | null;
  windDirectionDeg: number | null;
  visibilityKm: number | null;
  weatherCode: number | null;
  isDay: boolean | null;
  sunriseIso: string | null;
  sunsetIso: string | null;
  summary: string;
  /**
   * Compact 3D cloud samples around the receiver. The preferred source is
   * Open-Meteo's forecast model sampled on a bounded 3x3 horizontal grid at
   * three pressure levels. If that second request is unavailable we expose a
   * receiver-point fallback instead, so renderers never have to invent a
   * radar product that we do not have.
   */
  volumeCells: readonly WeatherVolumeCell[];
  volumeSource: WeatherVolumeSource;
}

export type WeatherVolumeSource = 'forecast-grid' | 'point-observation' | 'unavailable';
export type WeatherVolumeLayer = 'low' | 'mid' | 'high';

export interface WeatherVolumeCell {
  /** Local tangent-plane offset from the active receiver. */
  eastNm: number;
  northNm: number;
  /** Representative pressure-level altitude used by the 3D renderer. */
  altitudeFt: number;
  layer: WeatherVolumeLayer;
  cloudPct: number;
  humidityPct: number;
  /** Surface precipitation forecast at the cell's horizontal coordinate. */
  precipitationMm: number;
}

const DEFAULTS: WeatherState = {
  loading: false,
  error: null,
  updatedAtMs: null,
  latitude: null,
  longitude: null,
  temperatureC: null,
  apparentTemperatureC: null,
  humidityPct: null,
  cloudCoverPct: null,
  precipitationMm: null,
  rainMm: null,
  snowfallCm: null,
  windSpeedKph: null,
  windDirectionDeg: null,
  visibilityKm: null,
  weatherCode: null,
  isDay: null,
  sunriseIso: null,
  sunsetIso: null,
  summary: 'Waiting for weather',
  volumeCells: [],
  volumeSource: 'unavailable',
};

interface OpenMeteoCurrent {
  time?: string;
  temperature_2m?: number;
  apparent_temperature?: number;
  relative_humidity_2m?: number;
  cloud_cover?: number;
  precipitation?: number;
  rain?: number;
  snowfall?: number;
  wind_speed_10m?: number;
  wind_direction_10m?: number;
  visibility?: number;
  weather_code?: number;
  is_day?: number;
}

interface OpenMeteoDaily {
  sunrise?: string[];
  sunset?: string[];
}

interface OpenMeteoResponse {
  current?: OpenMeteoCurrent;
  daily?: OpenMeteoDaily;
}

interface OpenMeteoHourly {
  cloud_cover_low?: Array<number | null>;
  cloud_cover_mid?: Array<number | null>;
  cloud_cover_high?: Array<number | null>;
  relative_humidity_850hPa?: Array<number | null>;
  relative_humidity_700hPa?: Array<number | null>;
  relative_humidity_500hPa?: Array<number | null>;
  precipitation?: Array<number | null>;
}

interface OpenMeteoGridResponse {
  latitude?: number;
  longitude?: number;
  hourly?: OpenMeteoHourly;
}

const OPEN_METEO_URL = 'https://api.open-meteo.com/v1/forecast';
const WEATHER_CACHE_MS = 15 * 60 * 1000;
const GRID_RADIUS_NM = 120;
const GRID_AXIS = [-1, 0, 1] as const;
const VOLUME_LAYERS: ReadonlyArray<{
  layer: WeatherVolumeLayer;
  altitudeFt: number;
  cloudKey: keyof Pick<OpenMeteoHourly, 'cloud_cover_low' | 'cloud_cover_mid' | 'cloud_cover_high'>;
  humidityKey: keyof Pick<OpenMeteoHourly, 'relative_humidity_850hPa' | 'relative_humidity_700hPa' | 'relative_humidity_500hPa'>;
}> = [
  { layer: 'low', altitudeFt: 5_000, cloudKey: 'cloud_cover_low', humidityKey: 'relative_humidity_850hPa' },
  { layer: 'mid', altitudeFt: 10_000, cloudKey: 'cloud_cover_mid', humidityKey: 'relative_humidity_700hPa' },
  { layer: 'high', altitudeFt: 18_000, cloudKey: 'cloud_cover_high', humidityKey: 'relative_humidity_500hPa' },
];
const listeners = new Set<(state: Readonly<WeatherState>) => void>();
let current: WeatherState = { ...DEFAULTS };
let activeAborter: AbortController | null = null;
let lastFetchKey: string | null = null;
let lastFetchedAt = 0;

export function getWeatherState(): Readonly<WeatherState> {
  return current;
}

export function subscribeWeather(fn: (state: Readonly<WeatherState>) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function setWeatherState(next: Partial<WeatherState>): void {
  current = { ...current, ...next };
  for (const fn of listeners) fn(current);
}

export async function refreshWeather(latitude: number, longitude: number): Promise<void> {
  const key = `${latitude.toFixed(3)}|${longitude.toFixed(3)}`;
  const now = Date.now();
  if (key === lastFetchKey && now - lastFetchedAt < WEATHER_CACHE_MS) {
    return;
  }
  lastFetchKey = key;
  lastFetchedAt = now;

  activeAborter?.abort();
  const aborter = new AbortController();
  activeAborter = aborter;

  setWeatherState({
    loading: true,
    error: null,
    latitude,
    longitude,
  });

  try {
    // Keep the two products independent. Current conditions drive the HUD,
    // lighting, fog and wind. The small pressure-level grid adds honest 3D
    // structure, but its failure must never take the useful point report down.
    const [pointResult, gridResult] = await Promise.allSettled([
      fetchPointWeather(latitude, longitude, aborter.signal),
      fetchVolumeGrid(latitude, longitude, aborter.signal),
    ]);
    if (aborter.signal.aborted) return;

    if (pointResult.status === 'rejected') {
      throw pointResult.reason;
    }

    const body = pointResult.value;
    const currentRow = body.current ?? {};
    const hasForecastGrid = gridResult.status === 'fulfilled';
    const gridCells = hasForecastGrid ? gridResult.value : [];
    const fallbackCells = createPointObservationVolumeCells(currentRow);
    setWeatherState({
      loading: false,
      error: null,
      updatedAtMs: Date.now(),
      temperatureC: currentRow.temperature_2m ?? null,
      apparentTemperatureC: currentRow.apparent_temperature ?? null,
      humidityPct: currentRow.relative_humidity_2m ?? null,
      cloudCoverPct: currentRow.cloud_cover ?? null,
      precipitationMm: currentRow.precipitation ?? null,
      rainMm: currentRow.rain ?? null,
      snowfallCm: currentRow.snowfall ?? null,
      windSpeedKph: currentRow.wind_speed_10m ?? null,
      windDirectionDeg: currentRow.wind_direction_10m ?? null,
      visibilityKm: typeof currentRow.visibility === 'number' ? currentRow.visibility / 1000 : null,
      weatherCode: currentRow.weather_code ?? null,
      isDay: typeof currentRow.is_day === 'number' ? currentRow.is_day === 1 : null,
      sunriseIso: body.daily?.sunrise?.[0] ?? null,
      sunsetIso: body.daily?.sunset?.[0] ?? null,
      summary: summarizeWeather(currentRow.weather_code ?? null, currentRow.is_day === 1),
      volumeCells: hasForecastGrid ? gridCells : fallbackCells,
      volumeSource: hasForecastGrid
        ? 'forecast-grid'
        : 'point-observation',
    });
  } catch (err) {
    if (aborter.signal.aborted || (err as Error).name === 'AbortError') return;
    setWeatherState({
      loading: false,
      error: (err as Error).message,
      summary: 'Weather offline',
      volumeCells: [],
      volumeSource: 'unavailable',
    });
  } finally {
    if (activeAborter === aborter) {
      activeAborter = null;
    }
  }
}

async function fetchPointWeather(
  latitude: number,
  longitude: number,
  signal: AbortSignal,
): Promise<OpenMeteoResponse> {
  const params = new URLSearchParams({
    latitude: latitude.toFixed(5),
    longitude: longitude.toFixed(5),
    timezone: 'auto',
    current: [
      'temperature_2m',
      'apparent_temperature',
      'relative_humidity_2m',
      'cloud_cover',
      'precipitation',
      'rain',
      'snowfall',
      'wind_speed_10m',
      'wind_direction_10m',
      'visibility',
      'weather_code',
      'is_day',
    ].join(','),
    daily: 'sunrise,sunset',
    forecast_days: '1',
  });
  const res = await fetch(`${OPEN_METEO_URL}?${params.toString()}`, {
    signal,
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  return (await res.json()) as OpenMeteoResponse;
}

async function fetchVolumeGrid(
  latitude: number,
  longitude: number,
  signal: AbortSignal,
): Promise<WeatherVolumeCell[]> {
  // Nine paired coordinates in one Open-Meteo call. 120 NM spacing gives a
  // useful local volume without pretending this coarse forecast field is
  // precipitation radar or issuing one request per grid point.
  const cosLat = Math.max(0.2, Math.abs(Math.cos((latitude * Math.PI) / 180)));
  const points: Array<{ latitude: number; longitude: number }> = [];
  for (const northStep of GRID_AXIS) {
    for (const eastStep of GRID_AXIS) {
      points.push({
        latitude: clamp(latitude + (northStep * GRID_RADIUS_NM) / 60, -89.9, 89.9),
        longitude: wrapLongitude(longitude + (eastStep * GRID_RADIUS_NM) / (60 * cosLat)),
      });
    }
  }

  const params = new URLSearchParams({
    latitude: points.map((p) => p.latitude.toFixed(4)).join(','),
    longitude: points.map((p) => p.longitude.toFixed(4)).join(','),
    timezone: 'UTC',
    forecast_hours: '1',
    hourly: [
      'cloud_cover_low',
      'cloud_cover_mid',
      'cloud_cover_high',
      'relative_humidity_850hPa',
      'relative_humidity_700hPa',
      'relative_humidity_500hPa',
      'precipitation',
    ].join(','),
  });
  const res = await fetch(`${OPEN_METEO_URL}?${params.toString()}`, {
    signal,
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Open-Meteo volume HTTP ${res.status}`);
  const raw = (await res.json()) as OpenMeteoGridResponse | OpenMeteoGridResponse[];
  const rows = Array.isArray(raw) ? raw : [raw];
  const cells: WeatherVolumeCell[] = [];

  for (const row of rows.slice(0, points.length)) {
    if (typeof row.latitude !== 'number' || typeof row.longitude !== 'number') continue;
    const hourly = row.hourly;
    if (!hourly) continue;
    const northNm = (row.latitude - latitude) * 60;
    const eastNm = shortestLongitudeDelta(longitude, row.longitude) * 60 * cosLat;
    const precipitationMm = boundedValue(hourly.precipitation?.[0], 0, 100, 0);
    for (const layer of VOLUME_LAYERS) {
      const cloudPct = boundedValue(hourly[layer.cloudKey]?.[0], 0, 100, 0);
      const humidityPct = boundedValue(hourly[layer.humidityKey]?.[0], 0, 100, 0);
      // Skip completely dry/clear cells. This keeps the render payload
      // compact while retaining humid layers that can form visible haze.
      if (cloudPct < 2 && humidityPct < 55 && precipitationMm <= 0) continue;
      cells.push({
        eastNm,
        northNm,
        altitudeFt: layer.altitudeFt,
        layer: layer.layer,
        cloudPct,
        humidityPct,
        precipitationMm,
      });
    }
  }
  return cells;
}

function createPointObservationVolumeCells(currentRow: OpenMeteoCurrent): WeatherVolumeCell[] {
  const cloudPct = boundedValue(currentRow.cloud_cover, 0, 100, 0);
  const humidityPct = boundedValue(currentRow.relative_humidity_2m, 0, 100, 0);
  const precipitationMm = boundedValue(currentRow.precipitation, 0, 100, 0);
  if (cloudPct < 2 && humidityPct < 55 && precipitationMm <= 0) return [];
  return VOLUME_LAYERS.map((layer, index) => ({
    eastNm: 0,
    northNm: 0,
    altitudeFt: layer.altitudeFt,
    layer: layer.layer,
    // A point observation has no vertical cloud profile. Tapering the same
    // measured total cover avoids fabricating pressure-level observations.
    cloudPct: cloudPct * (index === 0 ? 1 : index === 1 ? 0.72 : 0.42),
    humidityPct: humidityPct * (index === 0 ? 1 : index === 1 ? 0.82 : 0.68),
    precipitationMm,
  }));
}

function boundedValue(value: number | null | undefined, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? clamp(value, min, max)
    : fallback;
}

function shortestLongitudeDelta(origin: number, target: number): number {
  return ((target - origin + 540) % 360) - 180;
}

function wrapLongitude(value: number): number {
  return ((value + 540) % 360) - 180;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function weatherLabel(code: number | null, isDay: boolean | null): string {
  if (code === null) return 'Unknown';
  switch (code) {
    case 0: return isDay ? 'Clear' : 'Clear night';
    case 1:
    case 2:
    case 3:
      return 'Cloudy';
    case 45:
    case 48:
      return 'Fog';
    case 51:
    case 53:
    case 55:
      return 'Drizzle';
    case 61:
    case 63:
    case 65:
      return 'Rain';
    case 71:
    case 73:
    case 75:
      return 'Snow';
    case 80:
    case 81:
    case 82:
      return 'Showers';
    case 95:
    case 96:
    case 99:
      return 'Thunder';
    default:
      return 'Mixed weather';
  }
}

function summarizeWeather(code: number | null, isDay: boolean | null): string {
  const label = weatherLabel(code, isDay);
  return label === 'Unknown' ? 'Waiting for weather' : label;
}
