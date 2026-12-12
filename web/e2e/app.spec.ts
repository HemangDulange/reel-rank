import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const LEGACY = 'file://' + fileURLToPath(new URL('../../legacy/index.html', import.meta.url));

const flush = (page: Page) => page.evaluate(() => (window as unknown as { __rr: { flush(): Promise<void> } }).__rr.flush());

async function fresh(page: Page) {
  await page.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
  await page.goto('/');
  await page.evaluate(() => new Promise<void>((res) => { const r = indexedDB.deleteDatabase('reelrank'); r.onsuccess = r.onerror = r.onblocked = () => res(); }));
  await page.reload();
  await expect(page.locator('#figs')).toContainText('120');
}

test('ranks films through duels, star buckets and undo', async ({ page }) => {
  await fresh(page);
  await expect(page.locator('#duel h2')).toHaveText('Start your film ranking');
  await page.click('#dSeen');
  await expect(page.locator('#list .item')).toHaveCount(1);
  await page.click('#dSeen'); // "Have you seen it?" -> yes
  await page.click('#pA');
  await expect(page.locator('#list .item')).toHaveCount(2);
  await page.click('#undo');
  await expect(page.locator('#list .item')).toHaveCount(1);
  // rate from the duel card: a 4-star film goes straight in (no other 4-star films yet)
  await page.locator('#duel .qs button').nth(3).click();
  await expect(page.locator('#list .item')).toHaveCount(2);
  await flush(page);
  await page.reload();
  await expect(page.locator('#list .item')).toHaveCount(2); // persisted in IndexedDB
});

test('search adds a TV show, which gets its own ranking', async ({ page }) => {
  await fresh(page);
  await page.goto('/#films');
  await page.click('#addBtn');
  await page.fill('#aQ', 'Panchayat');
  await expect(page.locator('#aRes .res').first()).toContainText('TV series');
  await page.locator('#aRes [data-seen]').first().click();
  await page.keyboard.press('Escape');
  await page.goto('/#ranking');
  await page.getByRole('button', { name: 'TV shows' }).click();
  await expect(page.locator('#duel h2')).toHaveText('Start your TV ranking');
  await page.click('#dSeen');
  await expect(page.locator('#list')).toContainText('Panchayat');
});

test('discover, detail sheet and stats render', async ({ page }) => {
  await fresh(page);
  await page.goto('/#discover');
  await page.click('[data-dc="popm"]');
  await expect(page.locator('#dWall .card')).toHaveCount(20);
  await page.locator('#dWall [data-seen]').first().click();
  await page.locator('#dWall .qs button').nth(4).first().click();
  await page.click('#dMore');
  await expect(page.locator('#dWall .card')).toHaveCount(40);
  await page.goto('/#films');
  await page.locator('#wall [data-open]').first().click();
  await expect(page.locator('#dTitle')).toBeVisible();
  await page.click('#dLike');
  await expect(page.locator('#dLike')).toHaveText('♥ Liked');
  await page.keyboard.press('Escape');
  await page.goto('/#stats');
  await expect(page.locator('#hist div')).toHaveCount(10);
});

test('imports a real export made by the v1 app', async ({ page, browser }) => {
  // make the export with v1 itself
  const ctx = await browser.newContext({ acceptDownloads: true });
  const v1 = await ctx.newPage();
  await v1.route(/^https?:\/\//, (r) => r.abort());
  v1.on('dialog', (d) => d.dismiss());
  await v1.goto(LEGACY);
  await v1.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('reelrank-v1', JSON.stringify({ v: 1, m: { 'the-godfather-1972': { r: 10, l: true, w: true, n: 'Best' }, 'heat-1995': { r: 8, w: true } }, order: ['the-godfather-1972', 'heat-1995'], custom: [{ id: 'panchayat-2020-tv', t: 'Panchayat', y: 2020, d: '', k: 'tv', tm: 1 }], removed: ['sunrise-1927'] }));
  });
  await v1.reload();
  const dl = v1.waitForEvent('download');
  await v1.click('#exportBtn');
  const file = test.info().outputPath('reelrank-export.json');
  await (await dl).saveAs(file);
  await ctx.close();

  await fresh(page);
  await page.setInputFiles('[data-testid="import-file"]', file);
  await expect(page.locator('#cfText')).toContainText('2 ranked titles');
  await page.click('#cfYes');
  await expect(page.locator('#list .item')).toHaveCount(2);
  await expect(page.locator('#figs')).toContainText('120titles'); // 120 - Sunrise + Panchayat
  await flush(page);
  await page.reload();
  await expect(page.locator('#list .item').first()).toContainText('The Godfather');
});
