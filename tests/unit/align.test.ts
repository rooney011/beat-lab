import { describe, expect, it } from 'vitest';
import { alignWords, withFit } from '../../src/lyrics/align';
import { parseLRC, songPace, wordTimes, type LyricLine } from '../../src/lyrics/lrc';
import { readVoice, VOICE_RATE as SR } from '../../src/lyrics/voice';

/** Deterministic noise and choices, so the songs (and the numbers asserted) never change. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const WORDS = 'paper river a lantern on my table under seven little engines slowly turning kettle for button'.split(
  ' ',
);

interface Song {
  left: Float32Array;
  right: Float32Array;
  lines: LyricLine[];
  truth: number[][];
}

/**
 * A made-up song: a "singer" in the centre (harmonics shaped by a new vowel for each word) over drums, bass and
 * chords panned to the sides. The sheet has line times only, off by up to 0.1 s, all moved by `shift`.
 */
function song(shift = 0): Song {
  const rnd = lcg(5);
  const beat = 60 / 104;
  const count = 12;
  const n = Math.round((count + 2) * 8 * beat * SR);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const add = (at: number, len: number, l: number, r: number, wave: (x: number) => number): void => {
    const from = Math.round(at * SR);
    for (let i = 0; i < len * SR && from + i < n; i++) {
      const v = wave(i / SR);
      left[from + i] += v * l;
      right[from + i] += v * r;
    }
  };
  const tone = (f: number, x: number, k: number): number => Math.sin(2 * Math.PI * f * k * x);
  for (let b = 0; b * beat < n / SR; b++) {
    const at = b * beat + (rnd() - 0.5) * 0.015;
    if (b % 2) add(at, 0.15, 1, 1, (x) => 0.2 * (rnd() * 2 - 1) * Math.exp(-x * 25));
    else add(at, 0.25, 1, 1, (x) => 0.35 * Math.sin(2 * Math.PI * 55 * x) * Math.exp(-x * 14));
    const root = [220, 175, 196, 165][Math.floor(b / 4) % 4];
    add(at, beat * 0.9, 1, 1, (x) => 0.1 * tone(root / 4, x, 1) * Math.exp(-x * 2));
    if (b % 4 === 0)
      for (const [f, l, r] of [
        [root, 1, 0.2],
        [root * 1.5, 0.2, 1],
      ])
        add(at, beat * 4, l, r, (x) => 0.05 * (tone(f, x, 1) + tone(f, x, 2) / 2 + tone(f, x, 3) / 3) * Math.exp(-x));
  }
  const truth: number[][] = [];
  const text: string[] = [];
  for (let l = 0; l < count; l++) {
    let t = (l + 1) * 8 * beat + (rnd() < 0.5 ? beat : 0);
    const times: number[] = [];
    const words: string[] = [];
    for (let i = 0; i < 5; i++) {
      const long = beat * (rnd() < 0.3 ? 1.5 : 0.75);
      const f0 = 180 + Math.floor(rnd() * 5) * 22;
      const formant = 500 + rnd() * 1600;
      const shape = Array.from({ length: 14 }, (_, k) => Math.exp(-(((f0 * (k + 1) - formant) / 500) ** 2)) + 0.15);
      add(t, long * 0.92, 1, 1, (x) => {
        let v = 0;
        for (let k = 0; k < shape.length; k++) v += shape[k] * tone(f0, x, k + 1);
        return 0.09 * v * Math.min(1, x / 0.03, (long * 0.92 - x) / 0.04);
      });
      times.push(t);
      words.push(WORDS[Math.floor(rnd() * WORDS.length)]);
      t += long;
    }
    truth.push(times);
    const tag = times[0] + (rnd() - 0.5) * 0.2 + shift;
    text.push(
      `[${String(Math.floor(tag / 60)).padStart(2, '0')}:${(tag % 60).toFixed(2).padStart(5, '0')}]${words.join(' ')}`,
    );
  }
  return { left, right, truth, lines: parseLRC(text.join('\n')) };
}

const typicalError = (times: (number[] | null)[], truth: number[][]): number => {
  const off = truth
    .flatMap((line, i) => line.map((t, j) => Math.abs(t - (times[i]?.[j] ?? Infinity))))
    .sort((a, b) => a - b);
  return off[off.length >> 1];
};

describe('fitting lyrics to the voice', () => {
  const plain = song();
  const voice = readVoice(plain.left, plain.right, SR);
  const fit = alignWords(plain.lines, voice, true);

  it('puts words where they are sung, closer than pacing alone', () => {
    expect(fit.shift).toBe(0);
    const pace = songPace(plain.lines);
    const paced = typicalError(
      plain.lines.map((l) => wordTimes(l, pace)),
      plain.truth,
    );
    const fitted = typicalError(fit.times, plain.truth);
    expect(fitted).toBeLessThan(0.08);
    expect(fitted).toBeLessThan(paced / 2);
  });

  it('gives the same answer every time', () => {
    expect(readVoice(plain.left, plain.right, SR)).toEqual(voice);
    expect(alignWords(plain.lines, voice, true)).toEqual(fit);
  });

  it('moves a sheet written for a version with a longer intro', () => {
    const late = song(2.3);
    const moved = alignWords(late.lines, voice, true);
    expect(Math.abs(moved.shift + 2.3)).toBeLessThan(0.15);
    expect(typicalError(moved.times, late.truth)).toBeLessThan(0.1);
  });

  it("leaves the lines of the listener's own file where they are", () => {
    expect(alignWords(song(2.3).lines, voice, false).shift).toBe(0);
  });

  it('keeps word times the sheet already has', () => {
    const own = parseLRC('[00:05.00]<00:05.00>paper <00:05.40>river\n[00:09.00]seven little engines');
    const kept = alignWords(own, voice, true);
    expect(kept.times[0]).toBeNull();
    expect(withFit(own, kept)[0].words.map((w) => w.t)).toEqual([5, 5.4]);
  });

  it('shows every line for as long as its words are sung, one line at a time', () => {
    const out = withFit(plain.lines, fit);
    out.forEach((l, i) => {
      for (const w of l.words) {
        expect(w.t).toBeGreaterThanOrEqual(l.t);
        expect(w.t).toBeLessThan(l.end);
      }
      if (out[i + 1]) expect(l.end).toBeLessThanOrEqual(out[i + 1].t);
    });
  });

  it('copes with silence and with nothing to place', () => {
    const quiet = readVoice(new Float32Array(SR * 12), new Float32Array(SR * 12), SR);
    const lines = parseLRC('[00:02.00]paper river lantern\n[00:05.00]');
    const { times } = alignWords(lines, quiet, true);
    expect(times[0]?.every(Number.isFinite)).toBe(true);
    expect(times[1]).toBeNull();
    expect(alignWords([], quiet, true)).toEqual({ times: [], shift: 0 });
  });
});
