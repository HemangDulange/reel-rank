import { expect, test } from '@playwright/test';

test('links a profile, logs duels and syncs to a second browser through the real API', async ({ browser }) => {
  const a = await (await browser.newContext()).newPage();
  await a.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
  await a.goto('/');
  // rank two films on device A (the second one through a real duel)
  await a.click('#dSeen');
  await a.click('#dSeen');
  await a.click('#pA');
  await expect(a.locator('#list .item')).toHaveCount(2);
  // create a profile: this browser's data is linked to it and sent to the server
  await expect(a.locator('#profile')).toBeVisible();
  await a.selectOption('#profile', '+');
  await a.fill('#profName', 'E2E Tester');
  await a.click('.profform button[type=submit]');
  await expect(a.locator('#save')).toHaveText('Synced to E2E Tester', { timeout: 15000 });

  const api = 'http://127.0.0.1:8010/api/profiles/e2e-tester';
  await expect.poll(async () => (await (await a.request.get(api + '/rankings')).json()).movie.length).toBe(2);
  const duels = await (await a.request.get(api + '/duels')).json();
  expect(duels.filter((d: { derived: boolean }) => !d.derived)).toHaveLength(1);

  // the backend's preference model now powers "For you" (explained), instead of TMDB's lists
  await a.goto('/#discover');
  await a.click('[data-dc="foryou"]');
  await expect(a.locator('#recSource')).toContainText('your own taste model', { timeout: 15000 });
  await expect(a.locator('#dWall .why').first()).toContainText(/Because you ranked|Matches your taste/);
  await a.goto('/#ranking');

  // device B: pick the same profile and receive everything
  const b = await (await browser.newContext()).newPage();
  await b.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
  await b.goto('/');
  await expect(b.locator('#profile')).toBeVisible();
  await b.selectOption('#profile', 'e2e-tester');
  await expect(b.locator('#list .item')).toHaveCount(2, { timeout: 15000 });
  // B rates the top film; A gets it on its next sync
  await b.locator('#list .ttl').first().click();
  await b.locator('#rate svg').nth(4).click({ position: { x: 20, y: 18 } });
  await b.keyboard.press('Escape');
  await expect.poll(async () => Object.values(await (await b.request.get(api + '/ratings')).json()), { timeout: 15000 }).toEqual([10]);
  await a.evaluate(() => (window as unknown as { __rr: { syncer: { syncNow(): Promise<boolean> } } }).__rr.syncer.syncNow());
  await expect(a.locator('#list .item').first()).toContainText('★★★★★');
});
