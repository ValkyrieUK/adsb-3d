import { getSettings, subscribeSettings, updateSettings } from '../core/settings';

export interface XrArControlsOptions {
  onRotate(deltaRad: number): void;
  onRecenter(): void;
}

export interface XrArControlsHandle {
  setActive(active: boolean): void;
  setPlaced(placed: boolean): void;
  destroy(): void;
}

const DEFAULT_AR_SCALE = 0.01;
const SCALE_MIN = 0.001;
const SCALE_MAX = 1.0;
const SCALE_STEP = 1.22;
const ROTATE_STEP_RAD = (Math.PI * 15) / 180;

export function mountXrArControls(opts: XrArControlsOptions): XrArControlsHandle {
  const root = document.createElement('div');
  root.className = 'xr-ar-controls';
  root.hidden = true;

  const status = document.createElement('div');
  status.className = 'xr-ar-status';
  root.appendChild(status);

  const buttons = document.createElement('div');
  buttons.className = 'xr-ar-button-row';
  const scaleDown = makeButton('-', 'Scale down');
  const scaleValue = document.createElement('span');
  scaleValue.className = 'xr-ar-scale-value';
  const scaleUp = makeButton('+', 'Scale up');
  const rotateLeft = makeButton('↺', 'Rotate left');
  const rotateRight = makeButton('↻', 'Rotate right');
  const recenter = makeButton('⌖', 'Recenter');
  buttons.append(scaleDown, scaleValue, scaleUp, rotateLeft, rotateRight, recenter);
  root.appendChild(buttons);

  const mapOpacity = makeSlider('map', 0, 100, getSettings().arMapOpacity);
  const labelDensity = makeSlider('labels', 0, 100, getSettings().labelDensity);
  root.append(mapOpacity.wrap, labelDensity.wrap);

  root.addEventListener('beforexrselect', (event) => {
    event.preventDefault();
  });
  for (const eventName of ['pointerdown', 'pointerup', 'pointermove', 'click']) {
    root.addEventListener(eventName, (event) => {
      event.stopPropagation();
    });
  }

  scaleDown.addEventListener('click', () => nudgeScale(1 / SCALE_STEP));
  scaleUp.addEventListener('click', () => nudgeScale(SCALE_STEP));
  rotateLeft.addEventListener('click', () => opts.onRotate(ROTATE_STEP_RAD));
  rotateRight.addEventListener('click', () => opts.onRotate(-ROTATE_STEP_RAD));
  recenter.addEventListener('click', opts.onRecenter);
  mapOpacity.input.addEventListener('input', () => {
    updateSettings({ arMapOpacity: Number(mapOpacity.input.value) });
  });
  labelDensity.input.addEventListener('input', () => {
    updateSettings({ labelDensity: Number(labelDensity.input.value) });
  });

  document.body.appendChild(root);

  let active = false;
  let placed = false;
  const unsubscribe = subscribeSettings(sync);
  sync();

  return {
    setActive(nextActive: boolean): void {
      active = nextActive;
      root.hidden = !active;
      sync();
    },
    setPlaced(nextPlaced: boolean): void {
      placed = nextPlaced;
      sync();
    },
    destroy(): void {
      unsubscribe();
      root.remove();
    },
  };

  function nudgeScale(factor: number): void {
    const next = clamp(getSettings().vrScale * factor, SCALE_MIN, SCALE_MAX);
    updateSettings({ vrScale: next });
  }

  function sync(): void {
    const s = getSettings();
    root.hidden = !active;
    root.dataset.placed = placed ? 'true' : 'false';
    status.textContent = placed ? 'placed' : 'scan floor';
    scaleValue.textContent = `${formatScale(s.vrScale)}x`;
    mapOpacity.input.value = String(s.arMapOpacity);
    mapOpacity.value.textContent = `${s.arMapOpacity}%`;
    labelDensity.input.value = String(s.labelDensity);
    labelDensity.value.textContent = s.labelDensity === 0 ? 'all' : String(s.labelDensity);
  }
}

function makeButton(text: string, label: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  button.setAttribute('aria-label', label);
  button.title = label;
  return button;
}

function makeSlider(
  label: string,
  min: number,
  max: number,
  initial: number,
): { wrap: HTMLLabelElement; input: HTMLInputElement; value: HTMLSpanElement } {
  const wrap = document.createElement('label');
  wrap.className = 'xr-ar-slider';
  const text = document.createElement('span');
  text.textContent = label;
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = '1';
  input.value = String(initial);
  const value = document.createElement('span');
  value.className = 'xr-ar-slider-value';
  wrap.append(text, input, value);
  return { wrap, input, value };
}

function formatScale(scale: number): string {
  const relative = scale / DEFAULT_AR_SCALE;
  if (relative >= 10) return relative.toFixed(0);
  return relative.toFixed(1);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
