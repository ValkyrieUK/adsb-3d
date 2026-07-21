import {
  AdditiveBlending,
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  DynamicDrawUsage,
  FogExp2,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  Points,
  PointsMaterial,
  Scene,
} from 'three';
import { ALT_EXAGGERATION, HOME, subscribeHome } from '../core/config';
import { computeSolarState } from '../core/astronomy';
import { getSettings, subscribeSettings } from '../core/settings';
import { getTheme, subscribeTheme } from '../core/theme';
import {
  getWeatherState,
  subscribeWeather,
  type WeatherState,
} from '../core/weather';

interface CloudVolume {
  root: Group;
  core: InstancedMesh;
  halo: InstancedMesh;
  geometry: IcosahedronGeometry;
  coreMaterial: MeshLambertMaterial;
  haloMaterial: MeshBasicMaterial;
  count: number;
}

interface PrecipitationVolume {
  mesh: LineSegments;
  positions: Float32Array;
  bases: Float32Array;
  seeds: Float32Array;
  speeds: Float32Array;
  activeStreaks: number;
  intensity: number;
  snow: boolean;
}

export interface AtmosphereController {
  update(nowMs: number): void;
  dispose(): void;
}

const STARS = 640;
const MAX_CLOUD_PUFFS = 256;
const MAX_PRECIP_STREAKS = 480;
const FT_PER_NM = 6076.12;
const matrixDummy = new Object3D();
const tempCloudColor = new Color();
const cloudBright = new Color('#e9f4ff');
const cloudStorm = new Color('#67788f');

/**
 * Day/night lighting plus a model-backed local weather volume.
 *
 * The weather cells are sampled from a small Open-Meteo forecast grid at
 * three pressure levels. They are not radar echoes: the renderer intentionally
 * treats them as broad cloud/humidity volumes, while precipitation streaks
 * visualize the model's surface precipitation field.
 */
export function createAtmosphere(
  scene: Scene,
  xrRoot: Group,
  ambient: AmbientLight,
  key: DirectionalLight,
): AtmosphereController {
  const starField = createStarField();
  scene.add(starField.mesh);

  const atmosphereRoot = new Group();
  atmosphereRoot.name = 'local-weather-volume';
  xrRoot.add(atmosphereRoot);

  const clouds = createCloudVolume();
  atmosphereRoot.add(clouds.root);
  const precipitation = createPrecipitationVolume();
  atmosphereRoot.add(precipitation.mesh);

  let currentTheme = getTheme();
  let currentWeather = getWeatherState();
  let dayNightCycle = getSettings().dayNightCycle;
  let weatherVolume = getSettings().weatherVolume;

  const applyWeatherData = (): void => {
    populateCloudVolume(clouds, currentWeather);
    populatePrecipitationVolume(precipitation, currentWeather);
    clouds.root.visible = weatherVolume && clouds.count > 0;
    precipitation.mesh.visible = weatherVolume && precipitation.activeStreaks > 0;
  };
  const syncTheme = (): void => {
    currentTheme = getTheme();
  };
  const syncSettings = (): void => {
    const settings = getSettings();
    dayNightCycle = settings.dayNightCycle;
    weatherVolume = settings.weatherVolume;
    clouds.root.visible = weatherVolume && clouds.count > 0;
    precipitation.mesh.visible = weatherVolume && precipitation.activeStreaks > 0;
  };
  const syncWeather = (): void => {
    currentWeather = getWeatherState();
    applyWeatherData();
  };

  const unsubTheme = subscribeTheme(syncTheme);
  const unsubSettings = subscribeSettings(syncSettings);
  const unsubWeather = subscribeWeather(syncWeather);
  const unsubHome = subscribeHome(() => {
    // Feed switching refreshes the weather store from main.ts. Hide the old
    // geospatial volume in the short interval before that new sample arrives.
    clouds.root.visible = false;
    precipitation.mesh.visible = false;
  });

  function update(nowMs: number): void {
    const solar = computeSolarState(new Date(nowMs), HOME.lat, HOME.lon);
    const themeSky = new Color(currentTheme.tokens.three.skyBg);
    const nightSky = new Color('#02040b');
    const dawnSky = new Color('#182238');
    const sky = themeSky.clone();

    if (dayNightCycle) {
      sky.lerp(nightSky, 1 - solar.daylight);
      if (solar.phase === 'dawn') sky.lerp(dawnSky, 0.32);
    }

    // A null background/fog means an AR passthrough session is active. Do not
    // accidentally repaint the framebuffer while advancing atmosphere state.
    if (scene.background !== null) scene.background = sky;
    if (scene.fog) {
      scene.fog.color.copy(sky);
      if (scene.fog instanceof FogExp2) {
        scene.fog.density = 0.0014
          + (1 - solar.daylight) * 0.0014
          + weatherFogFactor(currentWeather, weatherVolume);
      }
    }

    const sunMix = dayNightCycle ? solar.daylight : 0.95;
    ambient.intensity = 0.32 + sunMix * 0.52;
    ambient.color.copy(sky).lerp(new Color('#ffffff'), 0.18 + sunMix * 0.16);

    key.intensity = 0.45 + sunMix * 0.95;
    key.position.set(
      Math.sin((solar.azimuthDeg * Math.PI) / 180) * 160,
      Math.max(10, Math.sin((solar.altitudeDeg * Math.PI) / 180) * 220),
      -Math.cos((solar.azimuthDeg * Math.PI) / 180) * 160,
    );
    key.color.set(solar.phase === 'night' ? '#8db4ff' : solar.phase === 'dawn' ? '#ffb77f' : '#fff4d9');

    starField.mesh.visible = dayNightCycle ? solar.daylight < 0.38 : true;
    starField.material.opacity = starOpacity(solar.daylight, dayNightCycle);

    updateCloudVolume(clouds, currentWeather, weatherVolume, nowMs);
    updatePrecipitationVolume(precipitation, currentWeather, weatherVolume, nowMs);
  }

  function dispose(): void {
    unsubTheme();
    unsubSettings();
    unsubWeather();
    unsubHome();
    scene.remove(starField.mesh);
    xrRoot.remove(atmosphereRoot);
    starField.geometry.dispose();
    starField.material.dispose();
    clouds.geometry.dispose();
    clouds.coreMaterial.dispose();
    clouds.haloMaterial.dispose();
    precipitation.mesh.geometry.dispose();
    (precipitation.mesh.material as LineBasicMaterial).dispose();
  }

  applyWeatherData();
  update(Date.now());
  return { update, dispose };
}

function createStarField(): { mesh: Points; geometry: BufferGeometry; material: PointsMaterial } {
  const positions = new Float32Array(STARS * 3);
  for (let i = 0; i < STARS; i++) {
    const radius = 700 + pseudoRandom(i * 3 + 1) * 420;
    const theta = pseudoRandom(i * 3 + 2) * Math.PI * 2;
    const phi = Math.acos(2 * pseudoRandom(i * 3 + 3) - 1);
    positions[i * 3 + 0] = Math.sin(phi) * Math.cos(theta) * radius;
    positions[i * 3 + 1] = Math.cos(phi) * radius;
    positions[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * radius;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  const material = new PointsMaterial({
    color: 0xcde7ff,
    size: 1.1,
    sizeAttenuation: false,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const mesh = new Points(geometry, material);
  mesh.renderOrder = -50;
  return { mesh, geometry, material };
}

function createCloudVolume(): CloudVolume {
  // Icosahedra read as faceted cloud cells at a distance but cost far less
  // than hundreds of independent high-resolution transparent spheres.
  const geometry = new IcosahedronGeometry(1, 1);
  const coreMaterial = new MeshLambertMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
    side: DoubleSide,
  });
  const haloMaterial = new MeshBasicMaterial({
    color: 0xb9dcff,
    transparent: true,
    opacity: 0.035,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
  const core = new InstancedMesh(geometry, coreMaterial, MAX_CLOUD_PUFFS);
  const halo = new InstancedMesh(geometry, haloMaterial, MAX_CLOUD_PUFFS);
  core.name = 'weather-cloud-core';
  halo.name = 'weather-cloud-halo';
  core.count = 0;
  halo.count = 0;
  core.instanceMatrix.setUsage(DynamicDrawUsage);
  halo.instanceMatrix.setUsage(DynamicDrawUsage);
  // The instance transforms span the whole local forecast grid; skipping a
  // potentially stale aggregate bounding sphere avoids edge-cell pop-in.
  core.frustumCulled = false;
  halo.frustumCulled = false;
  core.renderOrder = -43;
  halo.renderOrder = -44;
  const root = new Group();
  root.name = 'weather-model-clouds';
  root.add(halo, core);
  return { root, core, halo, geometry, coreMaterial, haloMaterial, count: 0 };
}

function populateCloudVolume(volume: CloudVolume, weather: Readonly<WeatherState>): void {
  let instance = 0;
  let intensityTotal = 0;
  for (let cellIndex = 0; cellIndex < weather.volumeCells.length; cellIndex++) {
    const cell = weather.volumeCells[cellIndex]!;
    const cloud = clamp01(cell.cloudPct / 100);
    const humidity = clamp01((cell.humidityPct - 55) / 45);
    const intensity = Math.max(cloud, humidity * 0.55);
    if (intensity < 0.045) continue;
    const puffCount = Math.min(9, Math.max(2, Math.round(2 + intensity * 7)));
    const footprint = weather.volumeSource === 'forecast-grid' ? 45 : 72;
    const layerFlattening = cell.layer === 'high' ? 0.52 : cell.layer === 'mid' ? 0.68 : 0.82;

    for (let puff = 0; puff < puffCount && instance < MAX_CLOUD_PUFFS; puff++) {
      const seed = cellIndex * 31 + puff * 7 + 11;
      const angle = pseudoRandom(seed) * Math.PI * 2;
      const radial = Math.sqrt(pseudoRandom(seed + 1)) * footprint;
      const x = cell.eastNm + Math.cos(angle) * radial;
      const z = -cell.northNm + Math.sin(angle) * radial;
      const y = altitudeFtToSceneY(cell.altitudeFt)
        + (pseudoRandom(seed + 2) - 0.5) * (4 + intensity * 7);
      const width = 5 + pseudoRandom(seed + 3) * 8 + intensity * 7;
      const depth = 4 + pseudoRandom(seed + 4) * 7 + intensity * 5;
      const height = (2.2 + pseudoRandom(seed + 5) * 3.5 + intensity * 2.6) * layerFlattening;

      matrixDummy.position.set(x, y, z);
      matrixDummy.rotation.set(
        pseudoRandom(seed + 6) * 0.22,
        pseudoRandom(seed + 7) * Math.PI,
        pseudoRandom(seed + 8) * 0.16,
      );
      matrixDummy.scale.set(width, height, depth);
      matrixDummy.updateMatrix();
      volume.core.setMatrixAt(instance, matrixDummy.matrix);

      matrixDummy.scale.multiplyScalar(1.28);
      matrixDummy.updateMatrix();
      volume.halo.setMatrixAt(instance, matrixDummy.matrix);

      const stormMix = clamp01((cell.precipitationMm / 5) * 0.7 + (1 - cell.cloudPct / 100) * 0.12);
      tempCloudColor.copy(cloudBright).lerp(cloudStorm, stormMix);
      volume.core.setColorAt(instance, tempCloudColor);
      volume.halo.setColorAt(instance, tempCloudColor);
      intensityTotal += intensity;
      instance++;
    }
  }

  volume.count = instance;
  volume.core.count = instance;
  volume.halo.count = instance;
  volume.core.instanceMatrix.needsUpdate = true;
  volume.halo.instanceMatrix.needsUpdate = true;
  if (volume.core.instanceColor) volume.core.instanceColor.needsUpdate = true;
  if (volume.halo.instanceColor) volume.halo.instanceColor.needsUpdate = true;
  const averageIntensity = instance > 0 ? intensityTotal / instance : 0;
  volume.coreMaterial.opacity = 0.1 + averageIntensity * 0.19;
  volume.haloMaterial.opacity = 0.018 + averageIntensity * 0.045;
}

function updateCloudVolume(
  volume: CloudVolume,
  weather: Readonly<WeatherState>,
  enabled: boolean,
  nowMs: number,
): void {
  volume.root.visible = enabled && volume.count > 0;
  if (!volume.root.visible) return;
  // Broad, reversible wind advection gives the sampled cells life without
  // allowing them to drift away from their geospatial forecast positions.
  const direction = (((weather.windDirectionDeg ?? 0) + 180) * Math.PI) / 180;
  const speedFactor = clamp01((weather.windSpeedKph ?? 0) / 70);
  const drift = Math.sin(nowMs / 48_000) * (0.6 + speedFactor * 2.8);
  volume.root.position.set(Math.sin(direction) * drift, Math.sin(nowMs / 17_000) * 0.28, Math.cos(direction) * drift);
}

function createPrecipitationVolume(): PrecipitationVolume {
  const positions = new Float32Array(MAX_PRECIP_STREAKS * 2 * 3);
  const bases = new Float32Array(MAX_PRECIP_STREAKS * 3);
  const seeds = new Float32Array(MAX_PRECIP_STREAKS);
  const speeds = new Float32Array(MAX_PRECIP_STREAKS);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3).setUsage(DynamicDrawUsage));
  geometry.setDrawRange(0, 0);
  const material = new LineBasicMaterial({
    color: 0xb7d5ff,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const mesh = new LineSegments(geometry, material);
  mesh.name = 'weather-model-precipitation';
  mesh.frustumCulled = false;
  mesh.renderOrder = -42;
  return {
    mesh,
    positions,
    bases,
    seeds,
    speeds,
    activeStreaks: 0,
    intensity: 0,
    snow: false,
  };
}

function populatePrecipitationVolume(volume: PrecipitationVolume, weather: Readonly<WeatherState>): void {
  const lowCells = weather.volumeCells.filter((cell) => cell.layer === 'low' && cell.precipitationMm > 0.03);
  let streak = 0;
  let maxPrecipitation = 0;
  for (let cellIndex = 0; cellIndex < lowCells.length && streak < MAX_PRECIP_STREAKS; cellIndex++) {
    const cell = lowCells[cellIndex]!;
    maxPrecipitation = Math.max(maxPrecipitation, cell.precipitationMm);
    const intensity = clamp01(cell.precipitationMm / 5);
    const streakCount = Math.min(52, Math.max(12, Math.round(12 + Math.sqrt(intensity) * 40)));
    for (let local = 0; local < streakCount && streak < MAX_PRECIP_STREAKS; local++, streak++) {
      const seed = cellIndex * 71 + local * 13 + 5;
      const angle = pseudoRandom(seed) * Math.PI * 2;
      const radius = Math.sqrt(pseudoRandom(seed + 1)) * 34;
      volume.bases[streak * 3 + 0] = cell.eastNm + Math.cos(angle) * radius;
      volume.bases[streak * 3 + 1] = 2 + pseudoRandom(seed + 2) * (altitudeFtToSceneY(cell.altitudeFt) + 5);
      volume.bases[streak * 3 + 2] = -cell.northNm + Math.sin(angle) * radius;
      volume.seeds[streak] = pseudoRandom(seed + 3) * 1_000;
      volume.speeds[streak] = 7 + pseudoRandom(seed + 4) * 15;
    }
  }

  volume.activeStreaks = streak;
  volume.intensity = clamp01(maxPrecipitation / 5);
  volume.snow = (weather.snowfallCm ?? 0) > 0 || isSnowCode(weather.weatherCode);
  volume.mesh.geometry.setDrawRange(0, streak * 2);
  const material = volume.mesh.material as LineBasicMaterial;
  material.color.set(volume.snow ? '#edf7ff' : '#9dcaff');
  material.opacity = streak > 0 ? 0.18 + volume.intensity * 0.52 : 0;
}

function updatePrecipitationVolume(
  volume: PrecipitationVolume,
  weather: Readonly<WeatherState>,
  enabled: boolean,
  nowMs: number,
): void {
  const shouldShow = enabled && volume.activeStreaks > 0;
  volume.mesh.visible = shouldShow;
  if (!shouldShow) return;

  const t = nowMs / 1_000;
  const windDirection = (((weather.windDirectionDeg ?? 0) + 180) * Math.PI) / 180;
  const windSlant = clamp01((weather.windSpeedKph ?? 0) / 80) * 1.8;
  for (let i = 0; i < volume.activeStreaks; i++) {
    const speed = volume.snow ? volume.speeds[i]! * 0.24 : volume.speeds[i]!;
    const cloudTop = volume.bases[i * 3 + 1]!;
    const fallSpan = Math.max(3, cloudTop - 0.6);
    const offset = (t * speed + volume.seeds[i]!) % fallSpan;
    const baseIndex = i * 6;
    const x = volume.bases[i * 3 + 0]!;
    const top = 0.6 + ((fallSpan - offset) % fallSpan);
    const z = volume.bases[i * 3 + 2]!;
    const length = volume.snow ? 0.45 : 1.8 + volume.intensity * 2.2;
    volume.positions[baseIndex + 0] = x;
    volume.positions[baseIndex + 1] = top;
    volume.positions[baseIndex + 2] = z;
    volume.positions[baseIndex + 3] = x + Math.sin(windDirection) * windSlant;
    volume.positions[baseIndex + 4] = Math.max(0.28, top - length);
    volume.positions[baseIndex + 5] = z + Math.cos(windDirection) * windSlant;
  }
  (volume.mesh.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
}

function altitudeFtToSceneY(altitudeFt: number): number {
  return (altitudeFt / FT_PER_NM) * ALT_EXAGGERATION;
}

function starOpacity(daylight: number, dayNightCycle: boolean): number {
  if (!dayNightCycle) return 0.24;
  return Math.max(0, (0.4 - daylight) * 0.85);
}

function weatherFogFactor(weather: Readonly<WeatherState>, enabled: boolean): number {
  if (!enabled) return 0;
  const cloud = (weather.cloudCoverPct ?? 0) / 100;
  const visibility = weather.visibilityKm;
  const visibilityFactor = visibility === null ? 0 : clamp01((20 - visibility) / 20);
  const precipitationFactor = clamp01((weather.precipitationMm ?? 0) / 8);
  return cloud * 0.00065 + visibilityFactor * 0.0014 + precipitationFactor * 0.00145;
}

function isSnowCode(code: number | null): boolean {
  return code !== null && code >= 71 && code <= 77;
}

function pseudoRandom(seed: number): number {
  const value = Math.sin(seed * 12.9898 + 78.233) * 43_758.5453;
  return value - Math.floor(value);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}
