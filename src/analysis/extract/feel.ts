/**
 * How a whole song feels, on the same two axes the live reader uses (../mood.ts): arousal from how often and
 * how hard it hits, valence from how bright it is. It gives the library a mood before a song is ever played.
 */
import type { Spectrogram } from './spectral';

export interface Feel {
  /** 0..1, calm to energetic. */
  arousal: number;
  /** 0..1, dark to bright. */
  valence: number;
}

/** Quieter than this is a gap or a fade, and says nothing about the song. */
const SILENCE_DB = -50;
/** The live analyser's range; bins outside it read as its floor or ceiling. */
const MIN_DB = -100;
const MAX_DB = -30;

const unit = (x: number): number => Math.max(0, Math.min(1, x));

function band(mag: Float32Array, frameSize: number, sr: number, lo: number, hi: number): number {
  const from = Math.max(1, Math.floor((lo * frameSize) / sr));
  const to = Math.min(mag.length - 1, Math.ceil((hi * frameSize) / sr));
  let sum = 0;
  for (let i = from; i <= to; i++)
    sum += Math.max(MIN_DB, Math.min(MAX_DB, 20 * Math.log10(mag[i] / frameSize + 1e-9)));
  return sum / (to - from + 1);
}

/** Hits per second: peaks that clearly stand out of the onset envelope, at least 100 ms apart. */
function hitRate(onset: Float32Array, fps: number): number {
  const n = onset.length;
  if (n < 3) return 0;
  let mean = 0;
  for (const v of onset) mean += v / n;
  let spread = 0;
  for (const v of onset) spread += (v - mean) ** 2 / n;
  const floor = mean + Math.sqrt(spread);
  const apart = Math.round(fps * 0.1);
  let hits = 0;
  let last = -apart;
  for (let i = 1; i < n - 1; i++) {
    if (onset[i] < floor || onset[i] < onset[i - 1] || onset[i] < onset[i + 1] || i - last < apart) continue;
    hits++;
    last = i;
  }
  return (hits * fps) / n;
}

/** Hits a second, how far the level swings around its own average, and treble against bass in dB. */
function measure(
  mono: Float32Array,
  spec: Spectrogram,
  onset: Float32Array,
): [rate: number, punch: number, tilt: number] {
  const { mag, frameSize, hop, sr, fps } = spec;
  const follow = 1 - Math.exp(-1 / (fps * 0.4));
  let punch = 0;
  let tilt = 0;
  let env = 0;
  let heard = 0;
  for (let f = 0; f < mag.length; f++) {
    const from = f * hop;
    const to = Math.min(mono.length, from + frameSize);
    let sq = 0;
    for (let i = from; i < to; i++) sq += mono[i] * mono[i];
    const level = Math.sqrt(sq / frameSize);
    if (20 * Math.log10(level + 1e-9) <= SILENCE_DB) continue;
    heard++;
    tilt += band(mag[f], frameSize, sr, 2000, 8000) - band(mag[f], frameSize, sr, 60, 250);
    env = env ? env + (level - env) * follow : level;
    punch += Math.abs(level - env) / (env + 1e-4);
  }
  const n = Math.max(1, heard);
  return [hitRate(onset, fps), punch / n, tilt / n];
}

/**
 * The live reader's formula and thresholds, with two changes for reading a file. This onset envelope finds a
 * little under half the hits the live detectors do, so the rate's scale is halved; and a tempo only counts as
 * far as the song has the punch to carry it, because soft songs are easily read at double their real tempo.
 */
export function readFeel(mono: Float32Array, spec: Spectrogram, onset: Float32Array, bpm: number): Feel {
  const [rate, punch, tilt] = measure(mono, spec, onset);
  const fast = unit((bpm - 70) / 90) * unit(punch / 0.2);
  return {
    arousal: unit(0.3 * unit(rate / 2.4) + 0.3 * fast + 0.4 * unit((punch - 0.05) / 0.25)),
    valence: unit((tilt + 30) / 20),
  };
}
