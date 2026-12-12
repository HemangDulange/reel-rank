import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const RATINGS = [
  'Date,Name,Year,Letterboxd URI,Rating',
  '2024-01-01,The Godfather,1972,https://boxd.it/1,5',
  '2024-01-02,Parasite,2019,https://boxd.it/2,4.5',
  '2024-01-03,Spirited Away,2001,https://boxd.it/3,4',
  '2024-01-04,Psycho,1960,https://boxd.it/4,2.5',
  '2024-01-05,Heat,1995,https://boxd.it/5,1.5',
  '2024-01-06,Our Holiday Video,2020,https://boxd.it/6,3',
].join('\n');
const LIKES = 'Date,Name,Year,Letterboxd URI\n2024-01-07,Parasite,2019,https://boxd.it/2\n';

test.beforeEach(async ({ page }) => {
  await page.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
  await page.goto('/');
  await page.evaluate(() => new Promise<void>((res) => { const r = indexedDB.deleteDatabase('reelrank'); r.onsuccess = r.onerror = r.onblocked = () => res(); }));
  await page.reload();
});

async function importLetterboxd(page: import('@playwright/test').Page) {
  await page.click('#lbBtn');
  await page.locator('[data-testid="lb-file"]').setInputFiles([
    { name: 'ratings.csv', mimeType: 'text/csv', buffer: Buffer.from(RATINGS) },
    { name: 'films.csv', mimeType: 'text/csv', buffer: Buffer.from(LIKES) },
  ]);
  await expect(page.locator('#lbSummary')).toContainText('6 films');
  await expect(page.locator('#lbSummary')).toContainText('6 rated');
  // the e2e server has no TMDB key: everything is offered "as typed" and the dialog says why
  await expect(page.locator('#lbMsg')).toContainText("TMDB isn't configured");
  await expect(page.locator('#lbReview .lbxrow')).toHaveCount(6);
  // skip one film
  await page.locator('#lbReview .lbxrow', { hasText: 'Heat' }).getByLabel('Skip').check();
  await page.click('#lbImport');
  await expect(page.locator('#toast')).toContainText('Imported 5 films from Letterboxd (1 new)');
}

test('Letterboxd import: review screen, stars and likes land on existing and new titles', async ({ page }) => {
  await importLetterboxd(page);
  await page.goto('/#films');
  await page.fill('#q', 'Parasite');
  const card = page.locator('#wall .card', { hasText: 'Parasite' }).first();
  await expect(card).toContainText('★★★★½');
  await page.fill('#q', 'Our Holiday Video');
  await expect(page.locator('#wall .card', { hasText: 'Our Holiday Video' })).toContainText('★★★');
  await page.fill('#q', 'Heat');
  await expect(page.locator('#wall .card', { hasText: 'Heat' }).first()).not.toContainText('★');
  // stars became comparisons for the model (stored with the duel log, visible in the export)
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exportBtn')]);
  const path = await dl.path();
  const data = JSON.parse(readFileSync(path, 'utf8'));
  const lb = data.data['reelrank-duels-v2'].filter((d: { source: string }) => d.source === 'letterboxd');
  expect(lb.length).toBeGreaterThan(4);
  expect(lb).toContainEqual(expect.objectContaining({ w: 'the-godfather-1972', l: 'parasite-2019' }));
});

test('Taste match: export my profile, compare with a friend', async ({ page }) => {
  await importLetterboxd(page);
  await page.goto('/#stats');
  await page.click('#tasteLink');
  await page.fill('#tasteName', 'Hemang');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#tasteExport')]);
  expect(dl.suggestedFilename()).toBe('reelrank-profile-hemang.json');
  const mine = JSON.parse(readFileSync(await dl.path(), 'utf8'));
  expect(mine.format).toBe('reelrank-profile');
  expect(mine.ratings['the-godfather-1972']).toBe(5);

  const friend = {
    format: 'reelrank-profile', version: 1, name: 'Asha', exportedAt: '2026-12-12T00:00:00Z',
    titles: mine.titles, ranking: { movie: [], tv: [] },
    ratings: { 'the-godfather-1972': 5, 'parasite-2019': 4, 'spirited-away-2001': 4.5, 'psycho-1960': 1, 'our-holiday-video-2020': 3 },
    likes: ['the-godfather-1972'], watched: [],
  };
  await page.locator('[data-testid="taste-file"]').setInputFiles({ name: 'asha.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(friend)) });
  await expect(page.locator('#tasteScore')).toContainText(/\d+/);
  await expect(page.locator('#tasteResult')).toContainText('You and Asha have 5 titles in common');
  await expect(page.locator('#tasteResult')).toContainText(/Stars correlate at r = 0\.9\d/);
  await expect(page.locator('#tasteLove')).toContainText('The Godfather');
  await expect(page.locator('#tasteTogether li').first()).toBeVisible();
});
