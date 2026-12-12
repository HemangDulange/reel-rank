import { expect, test } from '@playwright/test';

test('TV leaderboard and deep dive (heatmap, changepoints, summary) from the API', async ({ page }) => {
  await page.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
  await page.goto('/#stats');
  await page.click('#lbLink');
  await expect(page.locator('#leaderboard li').first()).toContainText('Steady Show');
  await page.getByRole('button', { name: 'Biggest drops' }).click();
  await expect(page.locator('#leaderboard li').first()).toContainText('Drop Show');
  await page.locator('#leaderboard .lbrow').first().click();
  await expect(page.locator('#ddSummary')).toContainText(/Quality dropped from 8\.\d to 7\.\d starting S03E0\d/);
  await expect(page.locator('#heatmap rect')).toHaveCount(40);
  await expect(page.locator('#ratingline .shift.drop')).toHaveCount(1);
  // hovering a cell shows the episode, rating and votes
  await page.locator('#heatmap .hc').first().hover();
  await expect(page.locator('.tip')).toContainText(/S01E01 · Drop Show 1x1 · \d\.\d · [\d,]+ votes/);
});

test('deep dive explains what is missing when a show is not matched', async ({ page }) => {
  await page.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
  await page.goto('/');
  await page.evaluate(() => new Promise<void>((res) => { const r = indexedDB.deleteDatabase('reelrank'); r.onsuccess = r.onerror = r.onblocked = () => res(); }));
  await page.reload();
  await page.goto('/#films');
  await page.click('#addBtn');
  await page.locator('#aManual').click();
  await page.fill('#aT', 'Homemade Show');
  await page.selectOption('#aK', 'tv');
  await page.fill('#aY', '2019');
  await page.locator('#addForm button[type=submit]').click();
  await page.click('#tabDeep');
  await expect(page.locator('#ddErr')).toBeVisible();
});
