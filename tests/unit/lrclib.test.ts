import { afterEach, expect, it, vi } from 'vitest';
import { findSyncedLyrics } from '../../src/lyrics/lrclib';

afterEach(() => vi.unstubAllGlobals());

it('takes the version closest in length, and none that is far off', async () => {
  const found = (...durations: number[]): void =>
    void vi.stubGlobal('fetch', async () =>
      Response.json(durations.map((duration) => ({ duration, syncedLyrics: `[00:01.00]made for ${duration}` }))),
    );
  const query = { artist: '', title: 'Test Pressing', q: 'Test Pressing', duration: 200 };
  found(205, 196, 201);
  expect((await findSyncedLyrics(query))?.syncedLyrics).toContain('201');
  found(230, 150);
  expect(await findSyncedLyrics(query)).toBeNull();
});
