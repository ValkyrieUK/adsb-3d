import type { AircraftStore } from '../aircraft/store';
import { distanceFromHomeNm } from '../core/coords';

/**
 * UI-only orchestration for the Airspace shell. Domain state stays in the
 * existing stores; this module derives calm, human-readable scope summaries
 * and owns shell affordances such as focus mode and shortcut help.
 */
export function mountOperationsShell(store: AircraftStore): void {
  const airborne = document.getElementById('airborne-count');
  const ground = document.getElementById('ground-count');
  const farthest = document.getElementById('farthest-range');
  const zenButton = document.getElementById('zen-btn') as HTMLButtonElement | null;
  const helpButton = document.getElementById('help-btn') as HTMLButtonElement | null;
  const dialog = document.getElementById('shortcut-dialog') as HTMLElement | null;

  store.subscribe((snapshot) => {
    let airborneCount = 0;
    let groundCount = 0;
    let farthestNm = 0;
    for (const aircraft of snapshot.values()) {
      if (aircraft.onGround) groundCount++;
      else airborneCount++;
      farthestNm = Math.max(farthestNm, distanceFromHomeNm(aircraft.lat, aircraft.lon));
    }
    if (airborne) airborne.textContent = String(airborneCount);
    if (ground) ground.textContent = String(groundCount);
    if (farthest) farthest.textContent = farthestNm > 0 ? `${Math.round(farthestNm)} nm` : '—';
  });

  const setZen = (enabled: boolean): void => {
    document.body.classList.toggle('zen-mode', enabled);
    zenButton?.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    zenButton?.setAttribute('title', enabled ? 'Restore interface' : 'Distraction-free map');
  };

  const setHelpOpen = (open: boolean): void => {
    if (!dialog) return;
    dialog.hidden = !open;
    helpButton?.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) dialog.querySelector<HTMLButtonElement>('.shortcut-close')?.focus();
  };

  zenButton?.addEventListener('click', () => setZen(!document.body.classList.contains('zen-mode')));
  helpButton?.setAttribute('aria-haspopup', 'dialog');
  helpButton?.setAttribute('aria-expanded', 'false');
  helpButton?.addEventListener('click', () => setHelpOpen(true));
  dialog?.querySelector('.shortcut-close')?.addEventListener('click', () => setHelpOpen(false));
  dialog?.querySelector('.shortcut-backdrop')?.addEventListener('click', () => setHelpOpen(false));

  document.addEventListener('keydown', (event) => {
    const tag = (event.target as HTMLElement | null)?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (!typing && !event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'f' || event.key === 'F')) {
      setZen(!document.body.classList.contains('zen-mode'));
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      if (dialog && !dialog.hidden) {
        setHelpOpen(false);
        helpButton?.focus();
      } else if (document.body.classList.contains('zen-mode')) {
        setZen(false);
      }
    }
  });
}
