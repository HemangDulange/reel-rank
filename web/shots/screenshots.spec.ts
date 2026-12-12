import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const OUT = '../docs/screenshots';
const DEMO = 'http://127.0.0.1:4174/reel-rank/';
const FULL = 'http://127.0.0.1:4180/';
mkdirSync(OUT, { recursive: true });

/** The top of the ranking screen (list + duel), not the whole 70-title list. */
async function rankClip(page: Page, height = 780) {
  const b = (await page.locator('.rankgrid').boundingBox())!;
  return { x: b.x - 12, y: b.y - 12, width: b.width + 24, height };
}

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
}

test('ranking screens (demo build)', async ({ page }) => {
  await page.goto(DEMO + '#ranking');
  await expect(page.locator('#duel')).toBeVisible();
  await settle(page);
  await page.screenshot({ path: `${OUT}/ranked-list.png`, clip: await rankClip(page) });
  await page.locator('#duel').screenshot({ path: `${OUT}/duel.png` });

  await page.goto(DEMO + '#films');
  await expect(page.locator('#wall .card').first()).toBeVisible();
  await settle(page);
  await page.screenshot({ path: `${OUT}/poster-wall.png` });

  await page.goto(DEMO + '#discover');
  await expect(page.getByText(/Because you ranked/).first()).toBeVisible();
  await page.locator('#recSource').scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 330));
  await settle(page);
  await page.screenshot({ path: `${OUT}/recommendations.png` });

  await page.goto(DEMO + '#taste');
  await expect(page.locator('#tasteScore')).toBeVisible();
  await settle(page);
  await page.locator('#tasteResult').screenshot({ path: `${OUT}/taste-match.png` });
});

test('duel GIF (demo build)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(DEMO + '#ranking');
  await expect(page.locator('#duel')).toBeVisible();
  await settle(page);
  const dir = '/tmp/reelrank-gif';
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  let n = 0;
  const frame = async (times = 1) => {
    const buf = await page.screenshot({ clip: await rankClip(page, 700) });
    for (let i = 0; i < times; i++) writeFileSync(`${dir}/f${String(n++).padStart(3, '0')}.png`, buf);
  };
  await frame(3);
  for (let step = 0; step < 9; step++) {
    if (await page.locator('#pA').isVisible()) {
      const pick = step % 3 === 1 ? '#pB' : '#pA';
      await page.hover(pick);
      await page.waitForTimeout(150);
      await frame(2);
      await page.click(pick);
    } else if (await page.locator('#dSeen').isVisible()) {
      await page.hover('#dSeen');
      await frame(2);
      await page.click('#dSeen');
    } else break;
    await page.waitForTimeout(350);
    await frame(2);
  }
  await frame(4);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '3', '-i', `${dir}/f%03d.png`, '-vf',
    'scale=720:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4', `${OUT}/duel.gif`]);
});

test('TV deep dive (full build, local IMDb data)', async ({ page }) => {
  await page.goto(FULL + '#leaderboard');
  await expect(page.locator('#leaderboard .lbrow').first()).toBeVisible({ timeout: 30_000 });
  await settle(page);
  await page.screenshot({ path: `${OUT}/tv-leaderboard.png` });
  await page.getByRole('button', { name: 'Biggest drops' }).click();
  await page.locator('.lbrow', { hasText: 'House of Cards' }).first().click();
  await expect(page.locator('#ddModal #heatmap')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#ddModal #ratingline .shift').first()).toBeVisible();
  // hover one episode so the tooltip shows in the shot
  await page.locator('#ddModal #heatmap .hc').nth(40).hover().catch(() => undefined);
  await settle(page);
  await page.locator('#ddModal .sheet').screenshot({ path: `${OUT}/tv-deep-dive.png` });
});
