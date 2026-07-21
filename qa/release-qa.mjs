import { mkdir } from 'node:fs/promises';
import { chromium } from '/home/node/gstack/node_modules/playwright/index.mjs';

const baseUrl = process.env.ADSB_QA_URL ?? 'http://127.0.0.1:5173';
const outputDir = process.env.ADSB_QA_OUTPUT ?? new URL('./artifacts/', import.meta.url).pathname;
await mkdir(outputDir, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,BlockInsecurePrivateNetworkRequests',
    '--use-gl=swiftshader',
  ],
});
const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
const page = await context.newPage();
const errors = [];
const failedResponses = [];

page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`);
});
page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
page.on('response', (response) => {
  if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`);
});

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

try {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.locator('.ops-rail').waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator('#panel-list li:not(.spacer)').first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(2_500);

  const aircraft = Number((await page.locator('#aircraft-count').textContent())?.trim());
  assert(aircraft > 0, `Expected live aircraft, got ${aircraft}`);
  assert(await page.locator('#analytics-dashboard').isHidden(), 'Analytics must not cover the map on first load');
  assert(await page.locator('.camera-dock').isVisible(), 'Camera dock is missing');
  await page.locator('.settings-button').click();
  const settingsText = ((await page.locator('.settings-panel').textContent()) ?? '').replaceAll(/\s+/g, ' ');
  assert(settingsText.includes('3D airspace volume'), '3D airspace control is missing');
  assert(settingsText.includes('Scope sweep'), 'Scope-sweep control is missing');
  assert(settingsText.includes('Model weather volume'), 'Weather-volume control is missing');
  assert(settingsText.includes('Not radar'), 'Weather source disclosure is missing');
  await page.locator('.settings-button').click();
  await page.screenshot({ path: `${outputDir}/desktop.png`, fullPage: false });

  await page.locator('[data-action="analytics"]').first().click();
  await page.locator('#analytics-dashboard').waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(750);
  const analyticsTraffic = Number((await page.locator('#analytics-traffic').textContent())?.trim());
  assert(analyticsTraffic > 0, `Analytics did not receive live traffic: ${analyticsTraffic}`);
  assert(await page.locator('.analytics-close').isVisible(), 'Analytics close control is missing');
  await page.locator('#analytics-sync').filter({ hasText: /data current|history offline/ }).waitFor({ timeout: 20_000 });
  const positions = Number(((await page.locator('#analytics-period-positions').textContent()) ?? '0').replaceAll(',', ''));
  const databaseRows = Number(((await page.locator('#analytics-db-rows').textContent()) ?? '0').replaceAll(/[^\d]/g, ''));
  assert(positions > 0, `Historical positions did not populate: ${positions}`);
  assert(databaseRows > 0, `Database row count did not populate: ${databaseRows}`);
  await page.screenshot({ path: `${outputDir}/analytics.png`, fullPage: false });
  await page.locator('.analytics-close').click();
  await page.locator('#analytics-dashboard').waitFor({ state: 'hidden', timeout: 5_000 });

  await page.locator('[data-action="intelligence"]').first().click();
  await page.locator('#mission-control').waitFor({ state: 'visible', timeout: 5_000 });
  await page.screenshot({ path: `${outputDir}/intelligence.png`, fullPage: false });
  await page.locator('[data-action="close-intelligence"]').click();

  const rows = page.locator('#panel-list li:not(.spacer)');
  assert(await rows.count() >= 2, 'Need at least two live contacts for interaction QA');
  await rows.nth(0).click();
  assert(await page.locator('#panel-detail').isVisible(), 'Aircraft detail did not open');
  await page.locator('[data-action="measure"]').first().click();
  await rows.nth(0).click();
  await rows.nth(1).click();
  await page.locator('[data-role="measure-result"]').waitFor({ state: 'visible', timeout: 5_000 });
  const measurement = ((await page.locator('[data-role="measure-result"]').textContent()) ?? '').replaceAll(/\s+/g, ' ').trim();
  assert(measurement.includes('Horizontal'), 'Separation geometry did not render');
  assert(measurement.includes('Closest approach'), 'Closest-approach analysis did not render');
  await page.locator('[data-action="close-intelligence"]').click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('.ops-rail').waitFor({ state: 'visible', timeout: 15_000 });
  await page.locator('#panel-list li:not(.spacer)').first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(1_000);
  const railBox = await page.locator('.ops-rail').boundingBox();
  assert(railBox && railBox.x >= 0 && railBox.y >= 0 && railBox.x + railBox.width <= 390 && railBox.y + railBox.height <= 844,
    `Mobile tool rail escaped viewport: ${JSON.stringify(railBox)}`);
  await page.screenshot({ path: `${outputDir}/mobile.png`, fullPage: false });

  await page.locator('[data-action="analytics"]').first().click();
  const dashboardBox = await page.locator('#analytics-dashboard').boundingBox();
  assert(dashboardBox && dashboardBox.x >= 0 && dashboardBox.y >= 0 && dashboardBox.x + dashboardBox.width <= 390,
    `Mobile analytics escaped horizontally: ${JSON.stringify(dashboardBox)}`);
  await page.screenshot({ path: `${outputDir}/mobile-analytics.png`, fullPage: false });

  const result = {
    title: await page.title(),
    aircraft,
    analyticsTraffic,
    historicalPositions: positions,
    databaseRows,
    measurement,
    desktopOpsRail: true,
    analyticsClosable: true,
    mobileRail: railBox,
    mobileAnalytics: dashboardBox,
    errors,
    failedResponses,
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (errors.length > 0 || failedResponses.length > 0) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
