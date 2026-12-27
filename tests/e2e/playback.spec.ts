import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const fixture = (p: string): string => fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url));

const THREE = [
  fixture('tags/The Test Pressings - Midnight Signal.mp3'),
  fixture('audio/hype-128.flac'),
  fixture('audio/grit-150.flac'),
];

async function importThree(page: Page): Promise<void> {
  await page.goto('/?debug');
  // These tests are about the queue. The player hides after 2.5 s without input, and on a slow machine
  // that can fall between two presses, so keep it on screen.
  await page.evaluate(() =>
    (window as unknown as { beatLab: { set: (s: { autoHide: boolean }) => void } }).beatLab.set({ autoHide: false }),
  );
  await page.locator('#navLibrary').click();
  await expect(page.locator('[data-testid="library"]')).toBeVisible();
  await page.locator('.lib-import input[type="file"]').setInputFiles(THREE);
  await page.getByRole('tab', { name: 'Songs' }).click();
  await expect(page.locator('.lib-row')).toHaveCount(3, { timeout: 30_000 });
}

const npTitle = (page: Page): Promise<string> =>
  page
    .locator('#npTitle')
    .innerText()
    .then((t) => t.trim());

test('playing a song forms a queue; next and previous move through it', async ({ page }) => {
  await importThree(page);
  const rows = page.locator('.lib-row');
  const first = (await rows.nth(0).locator('.lib-row__title').innerText()).trim();

  await rows.nth(0).click();
  await expect(page.locator('[data-testid="library"]')).toBeHidden();
  await expect(page.locator('#npTitle')).toHaveText(first, { timeout: 15_000 });

  await page.locator('#btnNext').click();
  await expect(page.locator('#npTitle')).not.toHaveText(first);

  // Previous restarts the current track once it's more than 3s in (standard player behaviour), so a
  // second press steps back to the previous track. Press until we're there, however long Next took.
  await page.locator('#btnPrev').click();
  if ((await npTitle(page)) !== first) await page.locator('#btnPrev').click();
  await expect(page.locator('#npTitle')).toHaveText(first);
});

test('shuffle plays every queued track once before repeating', async ({ page }) => {
  await importThree(page);
  await page.locator('.lib-row').nth(0).click();
  await expect(page.locator('#npTitle')).not.toHaveText('No track yet', { timeout: 15_000 });

  await page.locator('#btnShuffle').click();
  await expect(page.locator('#btnShuffle')).toHaveAttribute('aria-pressed', 'true');

  const seen = new Set<string>();
  let prev = await npTitle(page);
  seen.add(prev);
  for (let i = 0; i < 2; i++) {
    await page.locator('#btnNext').click();
    await expect.poll(() => npTitle(page)).not.toBe(prev);
    prev = await npTitle(page);
    seen.add(prev);
  }
  expect(seen.size).toBe(3); // no repeats within one pass of the queue
});

test('the queue survives a reload', async ({ page }) => {
  await importThree(page);
  await page.locator('.lib-row').nth(0).click();
  await expect(page.locator('#npTitle')).not.toHaveText('No track yet', { timeout: 15_000 });

  await page.waitForTimeout(1800); // let the debounced play-state save land
  await page.reload();

  await page.locator('#navLibrary').click();
  await expect(page.locator('[data-testid="library"]')).toBeVisible();
  await page.getByRole('tab', { name: 'Queue' }).click();
  await expect(page.locator('.lib-row')).toHaveCount(3);
});

test('songs can be added to the queue, moved, taken out and cleared', async ({ page }) => {
  await importThree(page);
  // Play the album of one, so the queue starts with a single song.
  await page.getByRole('tab', { name: 'Albums' }).click();
  await page.locator('.lib-album', { hasText: 'Proof Sheets' }).click();
  await page.getByRole('button', { name: 'Play all' }).click();
  await expect(page.locator('#npTitle')).toHaveText('Midnight Signal', { timeout: 15_000 });

  await page.locator('#navLibrary').click();
  await page.getByRole('button', { name: 'Albums' }).click();
  await page.getByRole('tab', { name: 'Songs' }).click();
  await page.getByRole('button', { name: 'Add hype-128 to queue' }).click();
  await page.getByRole('button', { name: 'Add grit-150 to queue' }).click();
  await page.getByRole('button', { name: 'Add grit-150 to queue' }).click(); // once is enough
  await page.getByRole('tab', { name: 'Queue' }).click();
  const titles = page.locator('.lib-queue .lib-row__title');
  await expect(titles).toHaveText(['Midnight Signal', 'hype-128', 'grit-150']);

  // Keyboard: the handle takes the arrow keys and keeps the focus.
  const handle = page.getByRole('button', { name: /^Move grit-150/ });
  await handle.focus();
  await page.keyboard.press('ArrowUp');
  await expect(titles).toHaveText(['Midnight Signal', 'grit-150', 'hype-128']);
  await expect(handle).toBeFocused();

  // Pointer: drag it back down one row.
  const box = (await handle.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 64, { steps: 6 });
  await expect(page.locator('.lib-qrow.is-held')).toHaveCount(1);
  await page.waitForTimeout(100);
  await page.mouse.up();
  await expect(titles).toHaveText(['Midnight Signal', 'hype-128', 'grit-150']);

  await page.getByRole('button', { name: 'Remove hype-128 from the queue' }).click();
  await expect(titles).toHaveText(['Midnight Signal', 'grit-150']);

  // Clearing leaves the song that is playing alone.
  await page.getByRole('button', { name: 'Clear queue' }).click();
  await expect(titles).toHaveText(['Midnight Signal']);
  await expect(page.locator('#npTitle')).toHaveText('Midnight Signal');
  await expect(page.locator('#btnPlay')).toHaveAttribute('aria-label', 'Pause');
});

test("the library learns a song's tempo and mood without playing it", async ({ page }) => {
  await importThree(page);
  const row = page.locator('.lib-row', { hasText: 'grit-150' });
  await expect(row.locator('.lib-mood')).toHaveText(/^Grit/, { timeout: 30_000 });
  await expect(row.locator('.lib-mood')).toHaveClass(/is-guess/);
  await expect(row.locator('.c-bpm')).toHaveText(/^15[01]$/);
});

test('the OS media session reflects the current track', async ({ page }) => {
  await importThree(page);
  await page.locator('.lib-row').nth(0).click();
  await expect(page.locator('#npTitle')).not.toHaveText('No track yet', { timeout: 15_000 });

  const title = await npTitle(page);
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.title ?? null)).toBe(title);
  expect(await page.evaluate(() => navigator.mediaSession.playbackState)).toBe('playing');
});
