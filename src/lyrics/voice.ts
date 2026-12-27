/**
 * Finds where a singer starts new sounds in a decoded song, so lyric words can be placed on them
 * (see align.ts). Pure and deterministic. A lead voice is nearly always mixed to the centre, so what the
 * two channels share is kept and what sits to the sides is taken away. It is a hint, not a transcript:
 * drums and centred instruments leave marks too, and the aligner weighs that.
 */
import { fft, hann } from '../analysis/extract/fft';

export interface VoiceTrack {
  /** Frames a second in both curves; frame `i` is centred on `i / fps` seconds. */
  fps: number;
  /** How strongly a sung sound starts at this frame: 0 for nothing, about 1 for a typical start. */
  onset: Float32Array;
  /** How present the voice range is, 0..1 between the song's quiet and loud passages. */
  level: Float32Array;
}

/** Sample rate to decode to: the voice range ends well below its 5.5 kHz limit, and it halves the work. */
export const VOICE_RATE = 11_025;
const SIZE = 512;
const BANDS = 24;
const LOW_HZ = 220;
const HIGH_HZ = 5000;
/** Share of the repeating backing taken away. */
const REPEAT = 0.8;

/** Values at the given shares (0..1) of the sorted list. */
function shares(values: Float32Array, ...at: number[]): number[] {
  const sorted = Float32Array.from(values).sort();
  return at.map((p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0);
}

/** Running sum with a leading zero, for quick means over any stretch. */
function sums(values: Float32Array): Float64Array {
  const out = new Float64Array(values.length + 1);
  for (let i = 0; i < values.length; i++) out[i + 1] = out[i] + values[i];
  return out;
}

/** Mean over frames `from`..`to` (not included), kept inside the song. */
function mean(sum: Float64Array, from: number, to: number): number {
  const a = Math.max(0, Math.min(sum.length - 1, from));
  const b = Math.max(a, Math.min(sum.length - 1, to));
  return b > a ? (sum[b] - sum[a]) / (b - a) : 0;
}

/** The lag, in frames, at which the song repeats itself best (a bar, or a few), from its rhythm. */
function repeatLag(bands: Float32Array[], frames: number, fps: number): number {
  const flux = new Float32Array(frames);
  for (const b of bands) for (let f = 2; f < frames; f++) flux[f] += Math.max(0, b[f] - b[f - 2]);
  const avg = flux.reduce((a, b) => a + b, 0) / Math.max(1, frames);
  for (let f = 0; f < frames; f++) flux[f] -= avg;
  let lag = 0;
  let top = 0;
  for (let l = Math.round(fps * 1.2); l < Math.min(frames / 3, fps * 10); l++) {
    let sum = 0;
    for (let f = 0; f + l < frames; f += 2) sum += flux[f] * flux[f + l];
    sum /= frames - l;
    if (sum > top) [lag, top] = [l, sum];
  }
  return lag;
}

/**
 * Takes away what the song also plays at the same place in the repeats around it. Backing tracks loop; a
 * singer hardly ever repeats a sound at the same spot, so the voice is left standing clearer.
 */
function dropRepeats(band: Float32Array, lag: number): Float32Array {
  const near = [-3, -2, -1, 1, 2, 3].map((k) => k * lag);
  const out = new Float32Array(band.length);
  const seen: number[] = [];
  for (let f = 0; f < band.length; f++) {
    seen.length = 0;
    for (const d of near) {
      const g = f + d;
      if (g >= 1 && g < band.length - 1) seen.push(Math.max(band[g - 1], band[g], band[g + 1]));
    }
    seen.sort((a, b) => a - b);
    out[f] = Math.max(0, band[f] - (seen[seen.length >> 1] ?? 0) * REPEAT);
  }
  return out;
}

export function readVoice(left: Float32Array, right: Float32Array, sr: number): VoiceTrack {
  const hop = Math.round(sr / 100);
  const lead = SIZE / 2;
  const frames = Math.max(1, Math.floor(left.length / hop));
  const win = hann(SIZE);
  const re = new Float32Array(SIZE);
  const im = new Float32Array(SIZE);
  const edges = Array.from({ length: BANDS + 1 }, (_, b) =>
    Math.round((LOW_HZ * Math.pow(HIGH_HZ / LOW_HZ, b / BANDS) * SIZE) / sr),
  );
  let bands: Float32Array[] = Array.from({ length: BANDS }, () => new Float32Array(frames));
  const loud = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    // Both channels go through one transform: left as the real part, right as the imaginary part.
    for (let i = 0; i < SIZE; i++) {
      const j = f * hop - lead + i;
      const inside = j >= 0 && j < left.length;
      re[i] = inside ? left[j] * win[i] : 0;
      im[i] = inside ? right[j] * win[i] : 0;
    }
    fft(re, im);
    for (let b = 0; b < BANDS; b++) {
      let sum = 0;
      const to = Math.max(edges[b] + 1, edges[b + 1]);
      for (let k = edges[b]; k < to; k++) {
        const n = SIZE - k;
        const lr = (re[k] + re[n]) / 2;
        const li = (im[k] - im[n]) / 2;
        const rr = (im[k] + im[n]) / 2;
        const ri = (re[n] - re[k]) / 2;
        const shared = Math.max(0, Math.hypot(lr + rr, li + ri) - Math.hypot(lr - rr, li - ri)) / 2;
        sum += shared * shared;
      }
      bands[b][f] = Math.sqrt(sum / (to - edges[b]));
    }
  }
  const lag = repeatLag(bands, frames, sr / hop);
  if (lag) bands = bands.map((b) => dropRepeats(b, lag));
  for (const b of bands) for (let f = 0; f < frames; f++) loud[f] += b[f] * b[f];
  const [floor] = shares(loud, 0.6);
  const ref = Math.sqrt(floor / BANDS) / 2 + 1e-6;
  const raw = new Float32Array(frames);
  for (const band of bands) {
    for (let f = 0; f < frames; f++) band[f] = Math.log1p(band[f] / ref);
    const s = sums(band);
    // A sung sound lasts; a drum hit is mostly gone again by the later half of this stretch.
    for (let f = 0; f < frames; f++)
      raw[f] += Math.max(0, Math.min(mean(s, f, f + 5), mean(s, f + 5, f + 11)) - mean(s, f - 7, f - 1));
  }
  const around = sums(raw);
  const onset = new Float32Array(frames);
  for (let f = 0; f < frames; f++) onset[f] = Math.max(0, raw[f] - mean(around, f - 40, f + 41));
  const [top] = shares(onset, 0.93);
  if (top > 0) for (let f = 0; f < frames; f++) onset[f] = Math.min(2, onset[f] / top);
  for (let f = 0; f < frames; f++) loud[f] = Math.log(loud[f] + 1e-9);
  const [quiet, strong] = shares(loud, 0.1, 0.9);
  const spread = Math.max(1e-6, strong - quiet);
  const level = loud.map((v) => Math.max(0, Math.min(1, (v - quiet) / spread)));
  return { fps: sr / hop, onset, level };
}
