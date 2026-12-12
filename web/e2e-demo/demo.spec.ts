import { expect, test } from '@playwright/test';

test('the Pages demo runs with no backend and no third-party requests', async ({ page }) => {
  const outside: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.hostname !== '127.0.0.1' && !/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) outside.push(r.url());
  });
  await page.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
  await page.goto('./');
  await expect(page.locator('#demoBar')).toContainText('sample profile');
  // the sample profile is loaded: ranked list with drawn posters
  await expect(page.locator('#figs')).toContainText('120');
  await page.goto('./#ranking');
  await expect(page.locator('#list li:not(.empty)').first()).toBeVisible();
  // a duel is guided by the precomputed model scores
  // recommendations come from the bundled model output, with explanations
  await page.goto('./#discover');
  await expect(page.locator('#recSource')).toContainText('your own taste model');
  await expect(page.getByText(/Because you ranked/).first()).toBeVisible();
  // taste match shows the precomputed match with the sample friend
  await page.goto('./#taste');
  await expect(page.locator('#tasteScore')).toContainText(/\d+/);
  await expect(page.locator('#tasteDemo')).toBeVisible();
  // the IMDb deep dive is replaced by a note linking to screenshots
  await page.goto('./#leaderboard');
  await expect(page.locator('#lbDemo a')).toHaveAttribute('href', /docs\/screenshots/);
  // no API calls, no TMDB, no IMDb
  expect(outside).toEqual([]);
  const api = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('/api/')));
  expect(api).toEqual([]);
});
