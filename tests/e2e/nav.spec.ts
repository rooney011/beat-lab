import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const fixture = (p: string): string => fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url));

test('the tabs lead to the library, live input and settings, and Escape comes back', async ({ page }) => {
  await page.goto('/?debug');
  await expect(page.locator('#nav')).toBeVisible();

  await page.locator('#navLibrary').click();
  await expect(page.locator('[data-testid="library"]')).toBeVisible();
  await expect(page.locator('#navLibrary')).toHaveAttribute('aria-pressed', 'true');

  await page.locator('#navLive').click();
  await expect(page.locator('#input')).toBeVisible();
  await expect(page.locator('[data-testid="library"]')).toBeHidden();
  await expect(page.locator('#navLive')).toHaveAttribute('aria-pressed', 'true');

  await page.locator('#navSettings').click();
  await expect(page.locator('#settings')).toBeVisible();
  await expect(page.locator('#navSettings')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#navLive')).toHaveAttribute('aria-pressed', 'false');

  // Settings lie over the page they were opened from; with nothing playing, the last step is the cover.
  await page.keyboard.press('Escape');
  await expect(page.locator('#input')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#cover')).toBeVisible();
});

/** Import a song, play it, and come back to the library. */
async function playFromLibrary(page: Page, way = '#navLibrary'): Promise<void> {
  await page.goto('/?debug');
  // The tabs hide with the player after 2.5 s without input; a slow machine can get there between two presses.
  await page.evaluate(() =>
    (window as unknown as { beatLab: { set: (s: { autoHide: boolean }) => void } }).beatLab.set({ autoHide: false }),
  );
  await page.locator(way).click();
  await expect(page.locator('[data-testid="library"]')).toBeVisible();

  await page.locator('.lib-import input[type="file"]').setInputFiles(fixture('audio/grit-150.flac'));
  await page.getByRole('tab', { name: 'Songs' }).click();
  await expect(page.locator('.lib-row')).toHaveCount(1, { timeout: 30_000 });

  // Playing a track leaves for Now Playing; come back to the library via the nav.
  await page.locator('.lib-row').nth(0).click();
  await expect(page.locator('[data-testid="library"]')).toBeHidden();
  await page.locator('#navLibrary').click();
}

test('on a desktop the whole player stays on the library page', async ({ page }) => {
  await playFromLibrary(page);
  await expect(page.locator('#mini')).toBeHidden();
  await expect(page.locator('#np')).toBeVisible();
  await expect(page.locator('#npTitle')).toHaveText('grit-150');
  await page.locator('#btnPlay').click();
  await expect(page.locator('#btnPlay')).toHaveAttribute('aria-label', 'Play');
  await expect(page.locator('[data-testid="library"]')).toBeVisible();

  // Mix changes the stage, so it goes there first.
  await page.locator('#btnMix').click();
  await expect(page.locator('[data-testid="library"]')).toBeHidden();
  await expect(page.locator('#mix')).toBeVisible();
});

test('on a small screen the mini player opens Now Playing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await playFromLibrary(page, '#coverLibrary'); // no tabs on the phone's cover

  await expect(page.locator('#np')).toBeHidden();
  await expect(page.locator('#mini')).toBeVisible();
  await expect(page.locator('#miniTitle')).toHaveText('grit-150');

  await page.locator('#miniOpen').click();
  await expect(page.locator('[data-testid="library"]')).toBeHidden();
});
