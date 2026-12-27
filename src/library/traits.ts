import { clamp } from '../util/math';
import type { Track, TrackAnalysis } from './types';

/**
 * What a song is like at a glance, for the library's tables and the queue: tempo, key, energy and mood.
 * Pure, and small enough to live on the track itself, so lists never have to read the full analysis.
 */
export type Traits = Pick<Track, 'bpm' | 'key' | 'camelot' | 'energy'>;

/** How hard a song goes, 0..1: mostly how it moves, and a little how loud it was made. */
export function songEnergy(arousal: number, lufs?: number): number {
  const loud = lufs === undefined || !Number.isFinite(lufs) ? 0.5 : clamp((lufs + 24) / 18);
  return clamp(0.7 * arousal + 0.3 * loud);
}

export function traitsOf(a: Pick<TrackAnalysis, 'bpm' | 'key' | 'mood'>, lufs?: number): Traits {
  return {
    bpm: Math.round(a.bpm),
    key: a.key ? `${a.key.tonic} ${a.key.scale}` : undefined,
    camelot: a.key?.camelot,
    energy: a.mood && songEnergy(a.mood.arousal, lufs),
  };
}

/** Energy as 1..10, for the little bars. */
export function energyLevel(energy: number): number {
  return Math.max(1, Math.min(10, Math.round(energy * 10)));
}
