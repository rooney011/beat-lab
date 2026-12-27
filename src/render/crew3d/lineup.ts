/** Who stands where: line-ups for Band mode and the per-song dancer order for Visuals mode. No three.js. */
import type { Lineup } from '../../types';
import { hash, seededRandom } from '../../util/rand';

/** Cast ids in the order they are listed in cast.ts. */
export const CAST_IDS = ['riso', 'kiko', 'tape', 'sol', 'boon', 'pip'] as const;
export type CastId = (typeof CAST_IDS)[number];

export interface Line {
  /** These play an instrument; everyone else dances. */
  play: readonly CastId[];
  /** Metres from centre, metres toward the viewer, and the turn. */
  at: Record<CastId, readonly [x: number, z: number, turn: number]>;
  /** Dancers who take the floor, in order, and the spot they do it on. */
  stars: readonly CastId[];
  front: readonly [x: number, z: number];
}

export const LINES: Record<Lineup, Line> = {
  mix: {
    play: ['kiko', 'sol', 'boon', 'tape'],
    at: {
      pip: [-3.1, 0.4, 0.2],
      kiko: [-2.2, -0.25, 0.22],
      sol: [-1.2, 0.1, 0.1],
      boon: [0.75, -1.35, -0.05],
      tape: [2.15, -0.2, -0.38],
      riso: [3.15, 0.4, -0.2],
    },
    stars: ['riso', 'pip'],
    front: [-0.15, 1.15],
  },
  full: {
    play: ['kiko', 'sol', 'boon', 'tape', 'riso', 'pip'],
    at: {
      pip: [-3.05, 0.25, 0.25],
      kiko: [-1.95, 0.05, 0.2],
      sol: [-0.75, 0.4, 0.05],
      boon: [0.35, -1.25, 0],
      riso: [1.45, 0.4, -0.12],
      tape: [2.85, 0.05, -0.45],
    },
    stars: [],
    front: [0, 0],
  },
};

/** Where dancers stand on the sound line (0..1 across the stage), in the order they join. */
export const dancerSlots = (phone: boolean): readonly number[] =>
  phone ? [0.15, 0.84, 0.5] : [0.16, 0.84, 0.27, 0.73, 0.06, 0.94];

/** The order the cast joins in: shuffled per song, the same every time that song plays. */
export function dancerOrder(songKey: string): number[] {
  const r = seededRandom(hash(songKey + ':crew'));
  const list = CAST_IDS.map((_, i) => i);
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}
