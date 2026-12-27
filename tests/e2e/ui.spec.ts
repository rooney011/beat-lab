import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const fixture = (p: string): string => fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url));

/** Evaluate an expression against the app's debug handle `a` (the page is opened with ?debug). */
const read = <T = unknown>(page: Page, expr: string): Promise<T> =>
  page.evaluate(`(a => (${expr}))(window.beatLab)`) as Promise<T>;

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

test.beforeEach(async ({ page }) => {
  // The controls hide after 2.5 s without input, and on a slow machine that can fall between two presses.
  // Low quality is where automatic quality ends up without a graphics chip; starting there keeps songs in time.
  await page.addInitScript(() => {
    const key = 'beat-lab:settings:v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ autoHide: false, quality: 'low' }));
  });
  // Keep the tests hermetic: answer lyrics lookups locally.
  await page.route('https://lrclib.net/**', (route) =>
    route.fulfill({
      json: {
        trackName: 'Mock Song',
        artistName: 'Mock Artist',
        duration: 20,
        syncedLyrics: '[00:00.50]first mocked line\n[00:03.00]second mocked line',
      },
    }),
  );
});

test('cover → open a file → live stage, with no errors', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/?debug');
  await expect(page.locator('#coverTitle')).toBeVisible();
  await page.locator('#file').setInputFiles(fixture('audio/hype-128.flac'));
  await expect.poll(() => read(page, 'a.state.screen')).toBe('live');
  await expect(page.locator('#cover')).toBeHidden();
  await expect(page.locator('#npTitle')).toHaveText('hype-128');
  await expect.poll(() => read(page, 'a.stats.beats'), { timeout: 20_000 }).toBeGreaterThan(4);
  await expect(page.locator('#npChips')).toContainText('Lyrics · LRCLIB');
  expect(errors).toEqual([]);
});

test('the cover primary button and Play with no source open the file picker', async ({ page }) => {
  await page.goto('/?debug');
  const primary = page.getByRole('button', { name: 'Open a file' });
  await expect(primary).toBeVisible();
  const picker = page.waitForEvent('filechooser');
  await primary.click();
  expect(await picker).toBeTruthy();
  // With no source, togglePlay (Space / the play button) falls back to the picker too.
  const picker2 = page.waitForEvent('filechooser');
  await read(page, 'a.togglePlay()');
  expect(await picker2).toBeTruthy();
});

test('keyboard: dimensions, settings, shortcut sheet', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'keyboard flow is desktop-only');
  await page.goto('/?debug');
  await page.locator('#file').setInputFiles(fixture('audio/hype-128.flac'));
  await expect.poll(() => read(page, 'a.state.screen')).toBe('live');
  await page.keyboard.press('4');
  await expect.poll(() => read(page, 'a.state.dim')).toBe(3);
  await expect(page.locator('#btnAuto')).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('a');
  await expect(page.locator('#btnAuto')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('s');
  await expect(page.locator('#settings')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings')).toBeHidden();
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog')).toContainText('Shortcuts');
  await page.keyboard.press('Escape');
  await expect(page.locator('#scrim')).toBeHidden();
  await page.keyboard.press('.');
  await expect(page.locator('.settings [data-sync-val]')).toHaveText(/ms$/);
  await expect.poll(() => read(page, 'a.state.syncMs')).not.toBeNull();
});

test('a tagged MP3 shows its title, artist, cover art and looked-up lyrics', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/?debug');
  await page.locator('#file').setInputFiles(fixture('tags/The Test Pressings - Midnight Signal.mp3'));
  await expect(page.locator('#npTitle')).toHaveText('Midnight Signal');
  await expect(page.locator('#npArtist')).toHaveText('The Test Pressings');
  await expect(page.locator('#npAlbum')).toHaveText('Proof Sheets · 2024');
  await expect.poll(() => read(page, 'a.state.hasArt')).toBe(true);
  await expect(page.locator('#npChips')).toContainText('Lyrics · LRCLIB');
  await expect(page.locator('#npChips')).toContainText('MP3');
  expect(errors).toEqual([]);
});

test('a song dropped with its .lrc uses the file, not the lookup', async ({ page }) => {
  let lookups = 0;
  await page.route('https://lrclib.net/**', (route) => {
    lookups++;
    return route.abort();
  });
  await page.goto('/?debug');
  await page
    .locator('#file')
    .setInputFiles([fixture('audio/hype-128.flac'), fixture('audio/Night Press - Hype Test.lrc')]);
  await expect(page.locator('#npChips')).toContainText('Lyrics · LRC file');
  expect(lookups).toBe(0);
});

test('looked-up lyrics are fitted to the song in the background', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/?debug');
  await page.locator('#file').setInputFiles(fixture('audio/hype-128.flac'));
  await expect(page.locator('#npChips')).toContainText('Lyrics · LRCLIB');
  await expect.poll(() => read(page, 'a.lyrics.fitted'), { timeout: 30_000 }).toBe(true);
  expect(errors.filter((e) => /worker|Content Security/i.test(e))).toEqual([]);
});

test('settings survive a reload', async ({ page }) => {
  await page.goto('/?debug');
  await page.locator('#file').setInputFiles(fixture('audio/hype-128.flac'));
  await expect.poll(() => read(page, 'a.state.screen')).toBe('live');
  await page.locator('#btnMix').click();
  await page.locator('#btnCalm').click();
  await page.locator('#btnCrew').click();
  await page.waitForTimeout(500);
  await page.reload();
  await expect.poll(() => read(page, '[a.state.reduce, a.state.fx.dancers]')).toEqual([true, false]);
});

test('the sliders on the Settings page are kept', async ({ page }) => {
  await page.goto('/?debug');
  await read(page, 'a.openSettings()');
  await expect(page.locator('#settings')).toBeVisible();
  // Crossfade off is a real choice, not "unset".
  await page.locator('#crossRange').fill('0');
  await expect(page.locator('[data-cross-val]')).toHaveText('Off');
  await page.locator('#syncRange').fill('120');
  await expect(page.locator('.settings [data-sync-val]')).toHaveText(/120 ms$/);
  await page.locator('#autoMix').click();
  const mixed = await page.locator('#autoMix').getAttribute('aria-checked');
  await page.waitForTimeout(1800); // both savers wait for things to settle
  await page.reload();
  await read(page, 'a.openSettings()');
  await expect(page.locator('#crossRange')).toHaveValue('0');
  await expect(page.locator('#syncRange')).toHaveValue('120');
  await expect(page.locator('#autoMix')).toHaveAttribute('aria-checked', mixed ?? '');
});

test('everything on the pages fits the width of the screen', async ({ page }) => {
  await page.goto('/?debug');
  // Artwork may run off the edge on purpose; words and controls may not.
  const outside = (sel: string): Promise<string[]> =>
    page.locator(sel).evaluate((root) =>
      [...root.querySelectorAll('button, input, h2, h3, p, a')]
        .filter((el) => el.checkVisibility() && !el.closest('.vh') && !el.matches('.vh'))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.left < -1 || r.right > innerWidth + 1);
        })
        .map((el) => el.id || el.textContent || el.tagName),
    );
  expect(await outside('#cover')).toEqual([]);
  await expect(page.locator('#cover')).toBeVisible();
  for (const [open, sel] of [
    ['a.openInput()', '#input'],
    ['a.openSettings()', '#settings'],
    ['a.openLibrary()', '#library-root'],
  ]) {
    await read(page, open);
    await expect(page.locator(sel)).toBeVisible();
    if (sel === '#library-root') await expect(page.locator('.lib-empty')).toBeVisible();
    expect(await outside(sel), sel).toEqual([]);
  }
  await page.locator('.lib-import input[type="file"]').setInputFiles(fixture('audio/grit-150.flac'));
  await page.getByRole('tab', { name: 'Search' }).click();
  await page.locator('#lib-search').fill('grit');
  await expect(page.locator('.lib-row')).toHaveCount(1, { timeout: 30_000 });
  expect(await outside('#library-root')).toEqual([]);
});

test('the cover, Live input and the empty library fit a short window without scrolling', async ({ page }, info) => {
  await page.goto('/?debug');
  // A 1366 × 768 laptop with the browser's bars showing, and a small phone.
  await page.setViewportSize(
    info.project.name === 'phone' ? { width: 390, height: 740 } : { width: 1365, height: 649 },
  );
  const over = (sel: string): Promise<number> => page.locator(sel).evaluate((el) => el.scrollHeight - el.clientHeight);
  await expect(page.locator('#cover')).toBeVisible();
  await expect.poll(() => over('#cover'), { message: 'cover' }).toBeLessThanOrEqual(0);
  await page.locator('#file').setInputFiles(fixture('audio/hype-128.flac'));
  await expect.poll(() => read(page, 'a.state.screen')).toBe('live');
  // With the player showing there is less room still.
  await read(page, 'a.openInput()');
  await expect.poll(() => over('#input'), { message: 'live input' }).toBeLessThanOrEqual(0);
  if (info.project.name === 'phone') return; // the empty library stacks there, and scrolls
  await read(page, 'a.openLibrary()');
  await expect(page.locator('.lib-empty')).toBeVisible();
  await expect.poll(() => over('#library-root'), { message: 'library' }).toBeLessThanOrEqual(0);
});

test('microphone input (fake device)', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop');
  // Keep hold of the microphone the app is given, to see that it lets go of it.
  await page.addInitScript(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const stream = await open(c);
      (window as unknown as { heardTrack: MediaStreamTrack }).heardTrack = stream.getAudioTracks()[0];
      return stream;
    };
  });
  await page.goto('/?debug');
  await page.getByRole('button', { name: 'Use mic' }).click();
  await expect(page.getByRole('dialog')).toContainText('Let it hear the room');
  await page.getByRole('button', { name: 'Allow mic' }).click();
  await expect
    .poll(() => read(page, '[a.state.source, a.state.playing, a.state.screen]'))
    .toEqual(['mic', true, 'live']);
  await expect(page.locator('#npTitle')).toHaveText('Live from the mic');

  // The Live page shows what is on, and stopping there lets go of the microphone.
  await page.locator('#navLive').click();
  await expect(page.locator('#srcMic')).toHaveClass(/is-on/);
  await expect(page.locator('#btnMic')).toHaveText('Stop');
  await expect(page.locator('#npMeter')).toBeVisible();
  await page.locator('#btnMic').click();
  await expect.poll(() => read(page, 'a.state.source')).toBeNull();
  await expect(page.locator('#btnMic')).toHaveText('Use mic');
  await expect(page.locator('#np')).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as { heardTrack: MediaStreamTrack }).heardTrack.readyState)).toBe(
    'ended',
  );
});

test('phone: the Tab source is shown but unavailable and opens the help card', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone-only behaviour');
  // The test Chromium uses a desktop UA, which reports tab capture as supported; a real phone
  // cannot capture another tab's audio, so remove the API to reproduce that.
  await page.addInitScript(() => {
    try {
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { configurable: true, value: undefined });
    } catch {}
  });
  await page.goto('/?debug');
  // The phone cover keeps to three buttons; the sources have their own page.
  await page.locator('#coverLibrary').tap();
  await page.locator('#navLive').tap();
  const tab = page.locator('#btnTab');
  await expect(tab).toBeVisible();
  await expect(tab).toHaveClass(/is-off/);
  await tab.tap();
  await expect(page.getByRole('alertdialog')).toContainText("another tab's audio");
});

test("the page CSP has no eval; the model's permission is worker-scoped only", async ({ page }) => {
  const resp = await page.goto('/?debug');
  const pageCsp = resp?.headers()['content-security-policy'] ?? '';
  expect(pageCsp).toContain("script-src 'self'");
  // Neither 'unsafe-eval' nor 'wasm-unsafe-eval' may be on the page itself.
  expect(pageCsp).not.toContain('unsafe-eval');
});

test('the background starts on the listening globe, then moves to the mood scene', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop');
  await page.goto('/?debug');
  await page.locator('#file').setInputFiles(fixture('audio/hype-128.flac'));
  await expect.poll(() => read(page, 'a.state.screen')).toBe('live');
  const stage = page.locator('#stage');
  // A fresh song listens on the globe until the mood lands…
  await expect(stage).toHaveAttribute('data-scene', 'globe');
  // …then the read (≈8 s) crossfades into one of the mood's scenes.
  await expect.poll(() => stage.getAttribute('data-scene'), { timeout: 30_000 }).not.toBe('globe');
});

test('the listening orb shows in the chip while reading, then goes away once the mood is set', async ({
  page,
}, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop');
  await page.goto('/?debug');
  await page.locator('#file').setInputFiles(fixture('audio/hype-128.flac'));
  await expect.poll(() => read(page, 'a.state.screen')).toBe('live');
  const orb = page.locator('#npChips canvas.listening-orb');
  await expect(orb).toBeVisible();
  await expect.poll(() => read(page, 'a.state.mood'), { timeout: 30_000 }).not.toBeNull();
  await expect(orb).toHaveCount(0);
});

test('on-device model: the AI mood read takes over for a file', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'the model is heavy; covered on desktop');
  await page.goto('/?debug');
  await page.locator('#file').setInputFiles(fixture('audio/hype-128.flac'));
  await expect.poll(() => read(page, 'a.state.screen')).toBe('live');
  // The quick rule-based read lands first; the model (running under the /workers/ CSP, which grants
  // eval) then takes over. This is proof the worker-scoped exception works while the page stays strict.
  await expect(page.locator('#npChips')).toContainText('Mood · AI', { timeout: 60_000 });
  await expect.poll(() => read(page, 'a.state.aiActive')).toBe(true);
  await expect.poll(() => read(page, 'a.aiRead ? a.aiRead.inferenceMs >= 0 : false')).toBe(true);
});

test('Band mode: the switch and V key swap the stage, and the choice is remembered', async ({ page }, info) => {
  const errors = watchErrors(page);
  await page.goto('/?debug');
  await page.locator('#file').setInputFiles(fixture('audio/hype-128.flac'));
  await expect.poll(() => read(page, 'a.state.screen')).toBe('live');
  const stage = page.locator('#stage');
  await expect(page.locator('#modeVisuals')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#modeBand').click();
  await expect(page.locator('#modeBand')).toHaveAttribute('aria-pressed', 'true');
  // The 3D crew is its own chunk; it loads and draws under the strict page CSP.
  await expect(stage).toHaveAttribute('data-crew', 'band', { timeout: 45_000 });
  if (info.project.name === 'desktop') {
    await page.keyboard.press('v');
    await expect(page.locator('#modeVisuals')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('v');
  }
  await expect.poll(() => read(page, 'a.state.stageMode')).toBe('band');
  await page.waitForTimeout(500);
  await page.reload();
  await expect.poll(() => read(page, 'a.state.stageMode')).toBe('band');
  expect(errors).toEqual([]);
});

test('without 3D graphics, the flat crew dances and Band mode says why it cannot run', async ({ page }) => {
  await page.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return type.startsWith('webgl') ? null : (real as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof real;
  });
  await page.goto('/?debug');
  await page.locator('#file').setInputFiles(fixture('audio/hype-128.flac'));
  await expect.poll(() => read(page, 'a.state.screen')).toBe('live');
  await expect(page.locator('#stage')).toHaveAttribute('data-crew', 'flat');
  await page.locator('#modeBand').click();
  await expect(page.locator('#toastMsg')).toContainText('needs 3D graphics');
  await expect(page.locator('#modeVisuals')).toHaveAttribute('aria-pressed', 'true');
});

test('the Mix panel stays small and closes with Escape', async ({ page }) => {
  await page.goto('/?debug');
  await page.locator('#file').setInputFiles(fixture('audio/hype-128.flac'));
  await expect.poll(() => read(page, 'a.state.screen')).toBe('live');
  const mix = page.locator('#mix');
  await expect(mix).toBeHidden();
  await page.locator('#btnMix').click();
  await expect(mix).toBeVisible();
  const box = await mix.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(370);
  expect(box!.height).toBeLessThanOrEqual(270);
  await page.getByRole('radio', { name: 'Riso Heat' }).click();
  await expect(page.locator('#lookName')).toHaveText('Riso Heat');
  await page.keyboard.press('Escape');
  await expect(mix).toBeHidden();
});
