import {
  Color,
  Euler,
  Group,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Quaternion,
  RingGeometry,
  Scene,
  Vector3,
} from 'three';

interface XrFloorPlacementOptions {
  scene: Scene;
  camera: PerspectiveCamera;
  xrRoot: Group;
  getScale(): number;
}

export interface XrFloorPlacement {
  start(session: XRSession): Promise<void>;
  stop(): void;
  resetPlacement(): void;
  tick(frame?: XRFrame): void;
  placed: boolean;
}

const RETICLE_INNER_RADIUS_M = 0.14;
const RETICLE_OUTER_RADIUS_M = 0.17;

export function setupXrFloorPlacement(opts: XrFloorPlacementOptions): XrFloorPlacement {
  const { scene, camera, xrRoot, getScale } = opts;

  const reticleGeometry = new RingGeometry(
    RETICLE_INNER_RADIUS_M,
    RETICLE_OUTER_RADIUS_M,
    48,
  ).rotateX(-Math.PI / 2);
  const reticleMaterial = new MeshBasicMaterial({
    color: new Color(0x4cc8ff),
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });
  const reticle = new Mesh(reticleGeometry, reticleMaterial);
  reticle.name = 'xr-floor-reticle';
  reticle.matrixAutoUpdate = false;
  reticle.visible = false;
  scene.add(reticle);

  const tmpPosition = new Vector3();
  const tmpQuaternion = new Quaternion();
  const tmpScale = new Vector3();
  const tmpEuler = new Euler();

  let activeSession: XRSession | null = null;
  let viewerSpace: XRReferenceSpace | null = null;
  let referenceSpace: XRReferenceSpace | null = null;
  let hitTestSource: XRHitTestSource | null = null;
  let placed = false;

  const api: XrFloorPlacement = {
    get placed() {
      return placed;
    },
    async start(session: XRSession): Promise<void> {
      stop();
      activeSession = session;
      placed = false;
      xrRoot.visible = false;
      reticle.visible = false;
      session.addEventListener('select', placeAtReticle);

      try {
        viewerSpace = await session.requestReferenceSpace('viewer');
        referenceSpace = await requestPlacementReferenceSpace(session);
        if (activeSession !== session) return;
        const source = await requestFloorHitTestSource(session, viewerSpace);
        if (activeSession !== session) {
          source.cancel();
          return;
        }
        hitTestSource = source;
      } catch (err) {
        if (activeSession !== session) return;
        console.warn('[xr-floor] floor placement unavailable', err);
        placeFallbackInFrontOfCamera();
      }
    },
    stop,
    tick(frame?: XRFrame): void {
      if (!frame || !hitTestSource || !referenceSpace) return;
      try {
        const results = frame.getHitTestResults(hitTestSource);
        const pose = results[0]?.getPose(referenceSpace);
        if (!pose) {
          reticle.visible = false;
          return;
        }
        reticle.visible = true;
        reticle.matrix.fromArray(pose.transform.matrix);
      } catch (err) {
        reticle.visible = false;
        console.warn('[xr-floor] hit test failed', err);
      }
    },
    resetPlacement(): void {
      if (!activeSession) return;
      placed = false;
      xrRoot.visible = false;
    },
  };

  function stop(): void {
    if (activeSession) {
      activeSession.removeEventListener('select', placeAtReticle);
      activeSession = null;
    }
    hitTestSource?.cancel();
    hitTestSource = null;
    viewerSpace = null;
    referenceSpace = null;
    reticle.visible = false;
    placed = false;
  }

  function placeAtReticle(): void {
    if (!activeSession || !reticle.visible) return;
    reticle.matrix.decompose(tmpPosition, tmpQuaternion, tmpScale);
    xrRoot.position.copy(tmpPosition);
    xrRoot.scale.setScalar(getScale());
    xrRoot.rotation.set(0, cameraYaw(), 0);
    xrRoot.visible = true;
    placed = true;
  }

  function placeFallbackInFrontOfCamera(): void {
    camera.getWorldDirection(tmpPosition);
    tmpPosition.y = 0;
    tmpPosition.normalize().multiplyScalar(1.2);
    xrRoot.position.set(tmpPosition.x, 0, tmpPosition.z);
    xrRoot.scale.setScalar(getScale());
    xrRoot.rotation.set(0, cameraYaw(), 0);
    xrRoot.visible = true;
    placed = true;
  }

  function cameraYaw(): number {
    camera.getWorldQuaternion(tmpQuaternion);
    tmpEuler.setFromQuaternion(tmpQuaternion, 'YXZ');
    return tmpEuler.y;
  }

  return api;
}

async function requestPlacementReferenceSpace(session: XRSession): Promise<XRReferenceSpace> {
  try {
    return await session.requestReferenceSpace('local-floor');
  } catch {
    return session.requestReferenceSpace('local');
  }
}

async function requestFloorHitTestSource(
  session: XRSession,
  viewerSpace: XRReferenceSpace,
): Promise<XRHitTestSource> {
  if (!session.requestHitTestSource) {
    throw new Error('XRSession.requestHitTestSource is not available');
  }
  try {
    const source = await session.requestHitTestSource({
      space: viewerSpace,
      entityTypes: ['plane'],
    });
    if (!source) throw new Error('XRSession.requestHitTestSource returned no source');
    return source;
  } catch {
    const source = await session.requestHitTestSource({ space: viewerSpace });
    if (!source) throw new Error('XRSession.requestHitTestSource returned no source');
    return source;
  }
}
