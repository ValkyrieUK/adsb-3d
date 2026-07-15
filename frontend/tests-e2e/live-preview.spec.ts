import { expect, test } from '@playwright/test';

test.skip(!process.env.E2E_BASE_URL, 'requires a deployed preview with live backend routes');

test('live preview connects and shell interactions remain responsive', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.locator('#scene')).toBeVisible();
  await expect(page.locator('#loading-overlay')).toBeHidden({ timeout: 15_000 });
  await expect(page.locator('#feed-status')).not.toHaveText(/connecting/i, { timeout: 15_000 });

  await page.locator('#help-btn').click();
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeHidden();

  await page.keyboard.press('f');
  await expect(page.locator('body')).toHaveClass(/zen-mode/);
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).not.toHaveClass(/zen-mode/);

  await page.screenshot({ path: 'tests-e2e/screenshots/airspace-live-desktop.png' });
});

test('live phone view defaults to map-first and opens traffic as a sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('#loading-overlay')).toBeHidden({ timeout: 15_000 });

  const panel = page.locator('#aircraft-panel');
  await expect(panel).toHaveClass(/collapsed/);
  await page.screenshot({ path: 'tests-e2e/screenshots/airspace-live-phone.png' });

  await page.locator('#panel-toggle').click();
  await expect(panel).not.toHaveClass(/collapsed/);
  await page.waitForTimeout(800);
  const box = await panel.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'tests-e2e/screenshots/airspace-live-phone-traffic.png' });
});

test('historical replay opens, loads, and returns cleanly to live mode', async ({ page }) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page.locator('#loading-overlay')).toBeHidden({ timeout: 15_000 });

  await page.locator('#tc-mode-hist').click();
  await expect(page.locator('#tc-expanded')).toBeVisible();
  await expect(page.locator('#feed-status')).toContainText('historical', { timeout: 30_000 });
  await expect(page.locator('#loading-overlay')).toBeHidden({ timeout: 30_000 });
  await page.screenshot({ path: 'tests-e2e/screenshots/airspace-replay.png' });

  await page.locator('#tc-mode-live').click();
  await expect(page.locator('#tc-expanded')).toBeHidden();
  await expect(page.locator('#feed-status')).not.toContainText('historical', { timeout: 15_000 });
  expect(pageErrors).toEqual([]);
});
