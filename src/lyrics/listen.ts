/**
 * Fits line-timed lyrics to the voice in the song being played: decode on this device, then hand the
 * samples to a worker. Best-effort: on any failure the lyrics keep their syllable pacing (lrc.ts).
 */
import { downsampleTo } from '../ai/resample';
import { withFit, type Aligned } from './align';
import type { LyricLine } from './lrc';
import { VOICE_RATE } from './voice';
import type { VoiceRequest } from './voice-worker';

/** Longer files (mixes, albums in one file) would take too much memory to decode whole. */
const LONGEST_SECONDS = 15 * 60;
const TIMEOUT_MS = 90_000;

/** Left and right at the voice rate; a mono file gives the same samples twice. */
async function decode(file: Blob): Promise<[Float32Array, Float32Array]> {
  let ctx: OfflineAudioContext;
  try {
    ctx = new OfflineAudioContext(2, 1, VOICE_RATE);
  } catch {
    ctx = new OfflineAudioContext(2, 1, 44_100); // a browser that refuses low rates
  }
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  const side = (c: number): Float32Array =>
    Float32Array.from(downsampleTo(buf.getChannelData(c), buf.sampleRate, VOICE_RATE));
  return [side(0), side(buf.numberOfChannels > 1 ? 1 : 0)];
}

function run(req: VoiceRequest, signal: AbortSignal): Promise<Aligned | null> {
  return new Promise((resolve) => {
    const w = new Worker(new URL('./voice-worker.ts', import.meta.url), { type: 'classic' });
    const end = (r: Aligned | null): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      w.terminate();
      resolve(r);
    };
    const stop = (): void => end(null);
    const timer = setTimeout(stop, TIMEOUT_MS);
    signal.addEventListener('abort', stop);
    w.onmessage = (e: MessageEvent<Aligned>) => end(e.data);
    w.onerror = stop;
    w.postMessage(req, [req.left.buffer, req.right.buffer]);
  });
}

/** The lines with word times taken from the voice, or null to keep them as they are. */
export async function fitToVoice(
  file: Blob,
  lines: LyricLine[],
  opts: { duration: number; movable: boolean; signal: AbortSignal },
): Promise<LyricLine[] | null> {
  const { duration, movable, signal } = opts;
  if (duration > LONGEST_SECONDS || !lines.some((l) => l.words.length && l.words.every((w) => w.t === null)))
    return null;
  try {
    const [left, right] = await decode(file);
    if (signal.aborted) return null;
    const fit = await run({ left, right, lines, movable }, signal);
    return fit && !signal.aborted ? withFit(lines, fit) : null;
  } catch {
    return null;
  }
}
