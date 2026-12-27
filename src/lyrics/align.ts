/**
 * Places the words of line-timed lyrics on the singer. Lyric files usually say only when a line starts;
 * this fits each line's words to the voice onsets heard in the song (voice.ts), held together by how long
 * the words are to sing, so a line with no clear onsets still moves at a believable pace.
 * Pure and deterministic.
 */
import { finishLines, syllables, type LyricLine } from './lrc';
import type { VoiceTrack } from './voice';

/** Tuned on synthetic songs with known word times (tests/unit/align.test.ts keeps the result honest). */
export const FIT = {
  /** Seconds between the places a word may start. */
  step: 0.02,
  /** Pull of a voice onset. */
  onset: 1.6,
  /** How far a line's own time tag may be out, in seconds. */
  tag: 0.22,
  /** How far a word's length may stray from its syllables' share (natural log). */
  stretch: 0.42,
  /** The same for a word that runs long: singers hold words far more often than they rush them. */
  hold: 0.7,
  /** How far a line's pace may stray from the song's (natural log). */
  pace: 0.35,
};

/** Paces tried, in seconds a syllable. */
const PACES = Array.from({ length: 11 }, (_, i) => 0.1 * Math.pow(1.2, i));
const EARLY = 0.4;
/** The onset curve peaks this long after a sound really starts. */
const LAG = 0.05;
/** Another version of a song is rarely further out than this, in seconds. */
const MOST_SHIFT = 6;
/** How much better each word has to fit, on average, before the whole sheet is moved. */
const CLEARLY = 0.15;
/** Lines compared when looking for a shift. */
const SAMPLE = 16;
const LONGEST = 2.4;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

interface Line {
  at: number;
  until: number;
  /** Syllables of each word. */
  syl: number[];
}

/** The best word starts for one line at each pace, by dynamic programming over a 20 ms grid. */
function fitLine({ at, until, syl }: Line, voice: VoiceTrack): { times: number[]; score: number }[] {
  const { step } = FIT;
  const from = Math.max(0, at - EARLY);
  const slots = Math.max(2, Math.ceil((until - from) / step));
  const n = syl.length;
  const pull = new Float32Array(slots);
  for (let s = 0; s < slots; s++) {
    const f = Math.round((from + s * step + LAG) * voice.fps);
    pull[s] = FIT.onset * Math.max(voice.onset[f] ?? 0, voice.onset[f + 1] ?? 0);
  }
  const reach = Math.round(LONGEST / step);
  const ln = Float32Array.from({ length: reach + 1 }, (_, d) => Math.log(Math.max(1, d) * step));
  return PACES.map((pace) => {
    let score = new Float32Array(slots);
    for (let s = 0; s < slots; s++) {
      const late = (from + s * step - at) / FIT.tag;
      score[s] = pull[s] - (late * late) / 2;
    }
    const back: Int16Array[] = [];
    for (let i = 1; i < n; i++) {
      const next = new Float32Array(slots).fill(-1e9);
      const prev = new Int16Array(slots);
      const want = Math.log(syl[i - 1] * pace);
      const cost = ln.map((l) => ((l - want) / (l > want ? FIT.hold : FIT.stretch)) ** 2 / 2);
      for (let s = 1; s < slots; s++) {
        for (let d = Math.min(reach, s); d >= 3; d--) {
          const v = score[s - d] - cost[d];
          if (v > next[s]) {
            next[s] = v;
            prev[s] = s - d;
          }
        }
        next[s] += pull[s];
      }
      score = next;
      back.push(prev);
    }
    // The last word needs room before the next line starts.
    const tail = syl[n - 1] * pace;
    let end = 0;
    let top = -Infinity;
    for (let s = 0; s < slots; s++) {
      const over = Math.max(0, tail - (slots - s) * step) / tail;
      const v = score[s] - 2 * over * over;
      if (v > top) {
        top = v;
        end = s;
      }
    }
    const times = [from + end * step];
    for (let i = back.length - 1; i >= 0; i--) {
      end = back[i][end];
      times.unshift(from + end * step);
    }
    return { times, score: top };
  });
}

/** The time each line has before the next one starts (a line of silence counts), at most 10 s. */
const room = (lines: LyricLine[], i: number): number =>
  Math.min(10, i + 1 < lines.length ? lines[i + 1].t - lines[i].t : 6);

/** One singer, one song: lines may differ in pace, but not by much. Take the pace that suits them all. */
function fitSong(
  lines: (Line | null)[],
  voice: VoiceTrack,
  shift: number,
): { times: (number[] | null)[]; score: number } {
  const fits = lines.map((l) => (l ? fitLine({ ...l, at: l.at + shift, until: l.until + shift }, voice) : null));
  const pick = (fit: { score: number }[], song: number): [best: number, score: number] => {
    let best = 0;
    let top = -Infinity;
    fit.forEach((f, p) => {
      const off = Math.log(PACES[p] / PACES[song]) / FIT.pace;
      const v = f.score - (off * off) / 2;
      if (v > top) [best, top] = [p, v];
    });
    return [best, top];
  };
  const totals = PACES.map((_, song) => fits.reduce((sum, fit) => sum + (fit ? pick(fit, song)[1] : 0), 0));
  const score = Math.max(...totals);
  const song = totals.indexOf(score);
  return { times: fits.map((fit) => (fit ? fit[pick(fit, song)[0]].times : null)), score };
}

/** The shifts of the whole sheet, best first, at which its lines start where the voice comes in. */
function likelyShifts(lines: Line[], voice: VoiceTrack): number[] {
  const { fps, level, onset } = voice;
  const total = new Float64Array(level.length + 1);
  for (let i = 0; i < level.length; i++) total[i + 1] = total[i] + level[i];
  const mean = (a: number, b: number): number => {
    const from = clamp(a, 0, level.length);
    const to = clamp(b, from, level.length);
    return to > from ? (total[to] - total[from]) / (to - from) : 0;
  };
  const half = Math.round(fps * 0.6);
  const near = Math.round(fps * 0.12);
  const entry = new Float32Array(level.length);
  for (let f = 0; f < level.length; f++) {
    let hit = 0;
    for (let i = Math.max(0, f - near); i <= f + near && i < onset.length; i++) hit = Math.max(hit, onset[i]);
    entry[f] = mean(f, f + half) - mean(f - half, f - 4) + 0.15 * hit;
  }
  const tried: { shift: number; score: number }[] = [];
  for (let shift = -MOST_SHIFT; shift <= MOST_SHIFT; shift += 0.05) {
    let score = 0;
    for (const l of lines) score += entry[Math.round((l.at + shift) * fps)] ?? 0;
    tried.push({ shift, score });
  }
  tried.sort((a, b) => b.score - a.score);
  const out: number[] = [];
  for (const { shift } of tried)
    if (out.length < 5 && [0, ...out].every((o) => Math.abs(o - shift) > 0.3)) out.push(shift);
  return out;
}

export interface Aligned {
  /** Word start times for each line; null for a line that has its own, or nothing to place. */
  times: (number[] | null)[];
  /** Seconds the whole sheet was moved by, because it was written for another version of the song. */
  shift: number;
}

/**
 * Fit every line's words to the voice. With `movable`, first check whether the sheet belongs to another
 * version of the song (a longer intro, say) and move it as a whole.
 */
export function alignWords(lines: LyricLine[], voice: VoiceTrack, movable: boolean): Aligned {
  const jobs = lines.map((l, i): Line | null => {
    const sung = l.words.length > 0 && l.words.every((w) => w.t === null) && room(lines, i) > 0.3;
    return sung ? { at: l.t, until: l.t + room(lines, i), syl: l.words.map((w) => syllables(w.w)) } : null;
  });
  const real = jobs.filter((j) => j !== null);
  let shift = 0;
  // Moving every line is a big step, so it takes a fair number of lines and a clearly better fit.
  if (movable && real.length >= 8) {
    const every = Math.ceil(real.length / SAMPLE);
    const some = real.filter((_, i) => i % every === 0);
    const words = some.reduce((n, j) => n + j.syl.length, 0);
    let top = fitSong(some, voice, 0).score + words * CLEARLY;
    for (const s of likelyShifts(real, voice)) {
      const { score } = fitSong(some, voice, s);
      if (score > top) [shift, top] = [s, score];
    }
  }
  return { times: fitSong(jobs, voice, shift).times, shift };
}

/** The same lines with the fitted word times, starting and ending so that every word is on screen when sung. */
export function withFit(lines: LyricLine[], { times, shift }: Aligned): LyricLine[] {
  let sung = -Infinity;
  const out = lines.map((l, i): LyricLine => {
    const at = times[i];
    const t = Math.max(sung, Math.min(l.t + shift, at?.[0] ?? Infinity));
    if (at) sung = at[at.length - 1] + 0.15;
    return { ...l, t, words: l.words.map((w, j) => ({ w: w.w, t: at ? at[j] : w.t })) };
  });
  finishLines(out);
  // `finishLines` lets a line go after 6.5 s; a slow one stays until its last word has been sung.
  out.forEach((l, i) => {
    const last = times[i]?.at(-1);
    if (last !== undefined) l.end = Math.min(out[i + 1]?.t ?? Infinity, Math.max(l.end, last + 1.5));
  });
  return out;
}
