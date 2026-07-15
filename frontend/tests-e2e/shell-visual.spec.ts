import { expect, test } from '@playwright/test';

/**
 * Visual shell checks deliberately suppress the WebGL application bundle.
 * They exercise the responsive HTML/CSS contract in lightweight CI images
 * whose SwiftShader process cannot create a Three.js context. The real image
 * health/live-data path is covered by deployment smoke checks.
 */
test.beforeEach(async ({ page }) => {
  await page.route('**/config.js', (route) => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: '',
  }));
  await page.route('**/assets/index-*.js', (route) => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: '',
  }));
});

test('desktop shell has stable landmarks and no viewport overflow', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  await expect(page.locator('#hud')).toBeVisible();
  await expect(page.locator('#aircraft-panel')).toBeVisible();
  await expect(page.locator('#status')).toBeVisible();
  await expect(page.locator('#panel-search')).toHaveAttribute('placeholder', /Search flight/);

  const geometry = await page.evaluate(() => ({
    bodyWidth: document.body.scrollWidth,
    viewportWidth: window.innerWidth,
    bodyHeight: document.body.scrollHeight,
    viewportHeight: window.innerHeight,
    mainLandmarks: document.querySelectorAll('header, aside, footer').length,
  }));
  expect(geometry.bodyWidth).toBeLessThanOrEqual(geometry.viewportWidth);
  expect(geometry.bodyHeight).toBeLessThanOrEqual(geometry.viewportHeight);
  expect(geometry.mainLandmarks).toBeGreaterThanOrEqual(3);

  await page.screenshot({ path: 'tests-e2e/screenshots/airspace-desktop.png' });
});

test('phone layout presents a compact overview and bottom-sheet traffic', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  await page.locator('#aircraft-panel').evaluate((el) => el.classList.add('collapsed'));
  await page.waitForTimeout(260);
  await expect(page.locator('#hud')).toBeVisible();
  await expect(page.locator('#scope-metrics')).toBeVisible();
  await expect(page.locator('#panel-toggle')).toBeVisible();
  await expect(page.locator('#status')).toBeVisible();
  await page.screenshot({ path: 'tests-e2e/screenshots/airspace-phone-overview.png' });

  await page.locator('#aircraft-panel').evaluate((el) => el.classList.remove('collapsed'));
  await page.waitForTimeout(260);
  const sheet = page.locator('#aircraft-panel');
  await expect(sheet).toBeVisible();
  const box = await sheet.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'tests-e2e/screenshots/airspace-phone-traffic.png' });
});

test('shortcut dialog is legible and uses a modal landmark', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.locator('#shortcut-dialog').evaluate((el) => { (el as HTMLElement).hidden = false; });
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await expect(page.getByText('Distraction-free map')).toBeVisible();
  await page.screenshot({ path: 'tests-e2e/screenshots/airspace-shortcuts.png' });
});
