import { expect, test, type Page } from '@playwright/test';

const STUB_CONFIG_JS = `
window.FEEDS_CONFIG = [{
  id: 'local', name: 'Local',
  liveUrl: '/api/never', apiBase: '/api',
  home: { lat: 52.0, lon: -1.0, altFt: 300, name: 'Test' },
  color: '#4cc8ff', supportsWs: false, supportsHistory: false,
}];
window.TOWER_CONFIG = { hidden: true };
window.VOICE_CONFIG = { enabled: false };
`;

async function prepareSettingsDom(page: Page): Promise<void> {
  await page.locator('.settings-button').evaluate((button) => {
    if (!document.getElementById('e2e-settings-compositor-shim')) {
      const style = document.createElement('style');
      style.id = 'e2e-settings-compositor-shim';
      style.textContent = `
        .settings-panel,
        .settings-button {
          backdrop-filter: none !important;
          -webkit-backdrop-filter: none !important;
        }
        .settings-panel {
          transition: none !important;
          box-shadow: none !important;
        }
      `;
      document.head.appendChild(style);
    }
    const panel = document.querySelector<HTMLElement>('.settings-panel');
    if (!panel) throw new Error('Settings panel was not mounted');
    button.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
  });
}

test.describe('Phone AR integration', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/config.js', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: STUB_CONFIG_JS,
      }),
    );

    await page.addInitScript(() => {
      const calls: string[] = [];
      (window as unknown as { __xrCalls: string[] }).__xrCalls = calls;
      Object.defineProperty(navigator, 'xr', {
        configurable: true,
        value: {
          isSessionSupported: async () => false,
          requestSession: async (mode: string) => {
            calls.push(mode);
            throw new Error('Phone AR must not request WebXR');
          },
        },
      });

      const track = {
        stop: () => {
          (window as unknown as { __trackStopped?: boolean }).__trackStopped = true;
        },
      };
      const stream = new MediaStream();
      Object.defineProperty(stream, 'getTracks', {
        configurable: true,
        value: () => [track],
      });
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => stream,
        },
      });
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          watchPosition: (success: PositionCallback) => {
            setTimeout(() => {
              success({
                coords: {
                  latitude: 52.0,
                  longitude: -1.0,
                  altitude: 100,
                  accuracy: 8,
                  altitudeAccuracy: null,
                  heading: null,
                  speed: null,
                },
                timestamp: Date.now(),
              } as GeolocationPosition);
            }, 0);
            return 42;
          },
          clearWatch: (id: number) => {
            (window as unknown as { __clearedWatch?: number }).__clearedWatch = id;
          },
        },
      });

      class MockDeviceOrientationEvent extends Event {
        alpha: number | null;
        beta: number | null;
        gamma: number | null;
        webkitCompassHeading?: number;

        constructor(type: string, init: { alpha?: number; beta?: number; gamma?: number; webkitCompassHeading?: number } = {}) {
          super(type);
          this.alpha = init.alpha ?? null;
          this.beta = init.beta ?? null;
          this.gamma = init.gamma ?? null;
          this.webkitCompassHeading = init.webkitCompassHeading;
        }

        static async requestPermission(): Promise<'granted'> {
          return 'granted';
        }
      }
      Object.defineProperty(window, 'DeviceOrientationEvent', {
        configurable: true,
        value: MockDeviceOrientationEvent,
      });
    });
  });

  test('starts and exits Phone AR without requesting WebXR', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#scene')).toBeVisible();
    await prepareSettingsDom(page);

    await page.waitForFunction(() => {
      const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button.settings-action')).find((btn) =>
        btn.textContent?.includes('Phone AR'),
      );
      return Boolean(button && !button.disabled);
    });
    await page.evaluate(() => {
      const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button.settings-action')).find((btn) =>
        btn.textContent?.includes('Phone AR'),
      );
      if (!button) throw new Error('Missing settings action: Phone AR');
      button.click();
    });

    await page.waitForFunction(() => document.body.classList.contains('phone-ar-on'));
    const started = await page.evaluate(() => ({
      videoMounted: Boolean(document.getElementById('phone-ar-video')),
      overlayMounted: Boolean(document.getElementById('phone-ar-overlay')),
      bodyOn: document.body.classList.contains('phone-ar-on'),
    }));
    expect(started).toEqual({
      videoMounted: true,
      overlayMounted: true,
      bodyOn: true,
    });

    await page.evaluate(() => {
      window.dispatchEvent(
        new (window as unknown as { DeviceOrientationEvent: typeof DeviceOrientationEvent })
          .DeviceOrientationEvent('deviceorientation', {
            alpha: 0,
            beta: 90,
            gamma: 0,
            webkitCompassHeading: 45,
          } as DeviceOrientationEventInit),
      );
    });
    await page.waitForFunction(() =>
      (document.querySelector('.phone-ar-status')?.textContent ?? '').toLowerCase().includes('phone ar'),
    );

    const calls = await page.evaluate(() => (window as unknown as { __xrCalls: string[] }).__xrCalls);
    expect(calls).toEqual([]);

    await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>('.phone-ar-exit');
      if (!button) throw new Error('Missing Phone AR exit button');
      button.click();
    });
    await page.waitForFunction(() => !document.body.classList.contains('phone-ar-on'));
    expect(await page.evaluate(() => (window as unknown as { __trackStopped?: boolean }).__trackStopped)).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { __clearedWatch?: number }).__clearedWatch)).toBe(42);
  });
});
