import { describe, expect, it } from 'vitest';
import { analyseSignal } from '../../src/analysis/extract';
import { classifyMood } from '../../src/analysis/mood';
import { energyLevel, songEnergy, traitsOf } from '../../src/library/traits';

const SR = 22_050;

/** Deterministic noise in −1..1. */
function noise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

/** `seconds` of sound from a function of time and the noise source. */
function sound(seconds: number, at: (t: number, n: () => number) => number): Float32Array {
  const n = noise(7);
  return Float32Array.from({ length: seconds * SR }, (_, i) => at(i / SR, n));
}

const beat = (t: number, bpm: number, decay: number): number =>
  Math.exp(-((t * bpm) / 60 - Math.floor((t * bpm) / 60)) * decay);
const sine = (t: number, hz: number): number => Math.sin(2 * Math.PI * hz * t);

describe('a mood from the file', () => {
  const moodOf = (sig: Float32Array): string => {
    const { feel } = analyseSignal(sig, SR);
    return classifyMood(feel.arousal, feel.valence);
  };

  it('hits hard and bright: hype', () => {
    expect(moodOf(sound(12, (t, n) => 0.7 * beat(t, 132, 14) * n()))).toBe('hype');
  });
  it('hits hard and dark: grit', () => {
    expect(moodOf(sound(12, (t) => 0.8 * beat(t, 140, 12) * sine(t, 90)))).toBe('grit');
  });
  it('steady and airy: dreamy', () => {
    expect(moodOf(sound(12, (_, n) => 0.2 * n()))).toBe('dreamy');
  });
  it('steady and low: brooding', () => {
    expect(moodOf(sound(12, (t) => 0.4 * sine(t, 110) + 0.2 * sine(t, 165)))).toBe('brooding');
  });
  it('has something to say about silence, without NaN', () => {
    const { feel } = analyseSignal(new Float32Array(SR), SR);
    expect(Number.isFinite(feel.arousal) && Number.isFinite(feel.valence)).toBe(true);
  });
});

describe('traits', () => {
  it('energy grows with movement and with loudness, and stays in 0..1', () => {
    expect(songEnergy(0.9, -10)).toBeGreaterThan(songEnergy(0.3, -10));
    expect(songEnergy(0.5, -8)).toBeGreaterThan(songEnergy(0.5, -20));
    expect(songEnergy(1, 0)).toBe(1);
    expect(songEnergy(0, -80)).toBe(0);
    expect(songEnergy(0.5, -Infinity)).toBeCloseTo(songEnergy(0.5), 6);
  });

  it('copies tempo and key, and leaves energy out until the song has been read for mood', () => {
    const key = { tonic: 'A', scale: 'minor' as const, camelot: '8A' };
    expect(traitsOf({ bpm: 127.6, key })).toEqual({ bpm: 128, key: 'A minor', camelot: '8A', energy: undefined });
    const mood = { id: 'hype' as const, arousal: 0.8, valence: 0.7 };
    expect(traitsOf({ bpm: 128, key, mood }, -9).energy).toBeGreaterThan(0.7);
  });

  it('shows energy as 1 to 10 bars', () => {
    expect([0, 0.52, 1].map(energyLevel)).toEqual([1, 5, 10]);
  });
});
