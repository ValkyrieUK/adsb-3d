import { HOME } from './config';
import { normalizeDeg } from './geo';

export interface PhoneArLocation {
  lat: number;
  lon: number;
  altFt: number;
  accuracyM: number | null;
}

export interface PhoneArState {
  supported: boolean;
  active: boolean;
  starting: boolean;
  cameraReady: boolean;
  location: PhoneArLocation | null;
  headingDeg: number | null;
  pitchDeg: number | null;
  rollDeg: number | null;
  headingOffsetDeg: number;
  unavailableReason: string | null;
  lastError: string | null;
}

type PhoneArListener = (state: PhoneArState) => void;
type DeviceOrientationPermission = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied' | 'default'>;
};
type CompassOrientationEvent = DeviceOrientationEvent & {
  webkitCompassHeading?: number;
};

const listeners = new Set<PhoneArListener>();
let stream: MediaStream | null = null;
let watchId: number | null = null;
let rawHeadingDeg: number | null = null;

function supportReason(): string | null {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return 'Phone AR requires HTTPS for camera, location, and motion sensors.';
  }
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return 'This browser does not expose camera access.';
  }
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return 'This browser does not expose geolocation.';
  }
  if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
    return 'This browser does not expose device orientation sensors.';
  }
  return null;
}

let state: PhoneArState = {
  supported: supportReason() === null,
  active: false,
  starting: false,
  cameraReady: false,
  location: null,
  headingDeg: null,
  pitchDeg: null,
  rollDeg: null,
  headingOffsetDeg: 0,
  unavailableReason: supportReason(),
  lastError: null,
};

function emit(): void {
  for (const fn of listeners) fn(state);
}

function setState(patch: Partial<PhoneArState>): void {
  state = { ...state, ...patch };
  emit();
}

function correctedHeading(): number | null {
  return rawHeadingDeg === null ? null : normalizeDeg(rawHeadingDeg + state.headingOffsetDeg);
}

async function requestOrientationPermission(): Promise<void> {
  const ctor = (window as { DeviceOrientationEvent?: DeviceOrientationPermission })
    .DeviceOrientationEvent;
  if (!ctor?.requestPermission) return;
  const permission = await ctor.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Device orientation permission was denied.');
  }
}

function handleOrientation(event: DeviceOrientationEvent): void {
  const compass = event as CompassOrientationEvent;
  if (typeof compass.webkitCompassHeading === 'number') {
    rawHeadingDeg = normalizeDeg(compass.webkitCompassHeading);
  } else if (typeof event.alpha === 'number') {
    rawHeadingDeg = normalizeDeg(360 - event.alpha);
  }

  const pitchDeg =
    typeof event.beta === 'number'
      ? Math.max(-90, Math.min(90, 90 - event.beta))
      : state.pitchDeg;
  const rollDeg = typeof event.gamma === 'number' ? event.gamma : state.rollDeg;
  setState({
    headingDeg: correctedHeading(),
    pitchDeg,
    rollDeg,
  });
}

function handleLocation(pos: GeolocationPosition): void {
  const coords = pos.coords;
  setState({
    location: {
      lat: coords.latitude,
      lon: coords.longitude,
      altFt:
        typeof coords.altitude === 'number'
          ? coords.altitude * 3.280839895
          : HOME.altFt,
      accuracyM: typeof coords.accuracy === 'number' ? coords.accuracy : null,
    },
  });
}

function handleLocationError(err: GeolocationPositionError): void {
  setState({ lastError: `Location unavailable: ${err.message}` });
}

export function getPhoneArState(): Readonly<PhoneArState> {
  return state;
}

export function getPhoneArStream(): MediaStream | null {
  return stream;
}

export function subscribePhoneAr(fn: PhoneArListener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export async function startPhoneAr(): Promise<void> {
  if (state.active || state.starting) return;
  const reason = supportReason();
  if (reason) {
    setState({ supported: false, unavailableReason: reason, lastError: reason });
    throw new Error(reason);
  }

  setState({
    supported: true,
    unavailableReason: null,
    starting: true,
    lastError: null,
  });

  try {
    await requestOrientationPermission();
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });

    window.addEventListener('deviceorientation', handleOrientation, true);
    watchId = navigator.geolocation.watchPosition(handleLocation, handleLocationError, {
      enableHighAccuracy: true,
      maximumAge: 5000,
      timeout: 15000,
    });

    setState({ active: true, starting: false, cameraReady: true });
  } catch (err) {
    stopPhoneAr();
    const message = err instanceof Error ? err.message : String(err);
    setState({ starting: false, lastError: message });
    throw err;
  }
}

export function stopPhoneAr(): void {
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  window.removeEventListener('deviceorientation', handleOrientation, true);
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
    stream = null;
  }
  rawHeadingDeg = null;
  setState({
    active: false,
    starting: false,
    cameraReady: false,
    headingDeg: null,
    pitchDeg: null,
    rollDeg: null,
  });
}

export function nudgePhoneArHeading(deltaDeg: number): void {
  setState({
    headingOffsetDeg: normalizeDeg(state.headingOffsetDeg + deltaDeg),
    headingDeg: correctedHeading(),
  });
}

export function resetPhoneArHeading(): void {
  setState({ headingOffsetDeg: 0, headingDeg: correctedHeading() });
}

