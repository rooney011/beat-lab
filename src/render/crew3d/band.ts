/**
 * The band: backing patterns, instruments built from code, and hands that follow the notes. The patterns
 * are original, one bar of 16 steps per mood, and run on the beat clock rather than on the song's own parts.
 */
import { Euler, Group, Matrix4, Quaternion, Vector3, type BufferGeometry, type Mesh } from 'three';
import type { MoodId } from '../../types';
import type { Part } from './cast';
import { mod } from './moves';
import { Bake, UP, box, cap, cone, cyl, lathe, pipe, puff, sph, tor, type Triple } from './shapes';

interface Chart {
  /** Kick, snare, hats, bass, guitar, keys chords and congas: x = play. */
  k: string;
  s: string;
  h: string;
  b: string;
  g: string;
  c: string;
  p: string;
  /** Keys melody (0 = rest) and the root note of each bar. */
  m: number[];
  n: number[];
  /** Sung notes over two bars: [start step, length, pitch]. */
  v: [number, number, number][];
}

// prettier-ignore
const CHARTS: Record<MoodId, Chart> = {
  hype: { k: 'x...x...x...x...', s: '....x.......x...', h: '..x...x...x...x.', b: '..xx..x...xx.xx.', g: 'x..x..x...x.x...', c: 'x.....x...x.....', m: [12, 0, 15, 0, 19, 0, 15, 0, 17, 0, 15, 0, 12, 0, 10, 0], p: '..x..xx...x..x.x', n: [45, 45, 41, 43],
    v: [[0, 3, 7], [4, 2, 10], [6, 5, 12], [14, 2, 10], [16, 3, 7], [20, 2, 5], [22, 6, 3]] },
  grit: { k: 'x.....x..x......', s: '....x.......x...', h: 'x.x.x.x.x.x.x.x.', b: 'x.....x..x......', g: 'x.....x.x.....xx', c: 'x.......x.......', m: [0, 0, 12, 0, 0, 0, 15, 0, 0, 0, 10, 0, 12, 0, 0, 0], p: 'x..x..x...x.x...', n: [38, 38, 41, 36],
    v: [[2, 2, 0], [4, 2, 3], [6, 4, 0], [16, 2, 5], [18, 2, 3], [20, 6, 0]] },
  dreamy: { k: 'x.......x.x.....', s: '....x.......x...', h: 'x...x...x...x...', b: 'x..x..x...x.....', g: 'x..x..x..x..x.x.', c: 'x...............', m: [12, 0, 0, 19, 0, 0, 22, 0, 24, 0, 0, 19, 0, 0, 15, 0], p: 'x...x.x.x...x.x.', n: [41, 45, 48, 43],
    v: [[0, 6, 12], [8, 6, 10], [16, 4, 7], [20, 9, 5]] },
  brooding: { k: 'x.........x.....', s: '........x.......', h: 'x..x..x..x..x.x.', b: 'x.........x.....', g: 'x.......x.......', c: 'x...............', m: [0, 0, 0, 0, 12, 0, 0, 15, 0, 0, 0, 0, 14, 0, 0, 0], p: '....x..x....x..x', n: [33, 33, 36, 32],
    v: [[4, 7, 12], [14, 5, 10], [22, 7, 7]] },
};

export interface Song {
  /** Sixteenth-note position: four steps to a beat. */
  s: number;
  mood: MoodId;
  /** The song's own kick, and how loud its voice range is (0..1). */
  pulse: number;
  voice: number;
}
const newSong = (): Song => ({ s: 0, mood: 'dreamy', pulse: 0, voice: 0 });

export interface Instrument {
  group: Group;
  /** Where each hand is held, in body space; null = that hand is free. */
  grip: (Vector3 | null)[];
  song: Song;
  /** Kick pedal lift and mouth opening, 0..1. */
  pedal?: number;
  open?: number;
  /** Move the instrument and grips to the current step, before the arms are solved. */
  pre(chest: Vector3, Q1: Quaternion): void;
  /** Follow the solved hands (drumsticks). */
  post?(ends: Vector3[]): void;
}

type Drum = 'snare' | 'tomA' | 'tomB' | 'floor' | 'ride' | 'crash';

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
const ease = (x: number): number => {
  const u = clamp01(x);
  return u * u * (3 - 2 * u);
};
const on = (row: string, step: number): boolean => row[mod(step, 16)] === 'x';
const rootOf = (m: MoodId, step: number): number => CHARTS[m].n[mod(Math.floor(step / 16), 4)];

/** Drum chart: hand 1 = right (ride), 0 = left (snare). The last beat of every two bars is a tom fill. */
export function drumHit(m: MoodId, step: number, hand: 0 | 1): Drum | null {
  const a = mod(step, 32);
  const P = CHARTS[m];
  if (a >= 28) return hand === (a % 2 ? 0 : 1) ? (['tomA', 'tomA', 'tomB', 'floor'] as const)[a - 28] : null;
  if (hand) return on(P.h, a) ? 'ride' : null;
  return a === 0 ? 'crash' : on(P.s, a) ? 'snare' : null;
}

interface Around<T> {
  /** Previous and next step that has a note, and what was found there. */
  p: number;
  n: number;
  a: T;
  b: T;
  since: number;
  to: number;
}
/** The notes on either side of position `s`. */
export function around<T>(f: (step: number) => T, s: number): Around<T> {
  const o = Math.floor(s + 1e-6);
  let p = o;
  let n = o + 1;
  while (p > o - 34 && !f(p)) p--;
  while (n < o + 34 && !f(n)) n++;
  return { p, n, a: f(p), b: f(n), since: s - p, to: n - s };
}
type Gap = Around<unknown>;
/** 0 at a hit, up to 1 in between. */
const lift = (e: Gap, up = 1.3, dn = 0.9): number => ease(Math.min(1, e.since / up, e.to / dn));
/** Strings are crossed exactly on the note: down through 0 at the hit, back up in between. */
function strum(e: Gap, w: number): number {
  if (e.since < 0.5) return -w * (e.since / 0.5);
  if (e.to < 0.35) return w * (e.to / 0.35);
  return -w + 2 * w * ease((e.since - 0.5) / Math.max(0.1, e.n - e.p - 0.85));
}

const GOLD = '#ffcf3a';
const STEEL = '#cfd3de';
const BLK = '#1a1926';
const SIDES = [1, -1] as const;

interface AxeSpec {
  part: 'g' | 'b';
  str: number;
  neck: number;
  size: number;
  swing: number;
  tilt: number;
  at: Triple;
  color: string;
  guard: string;
  shape: [number, number][];
  strap: Triple[];
}
// prettier-ignore
function axe(o: AxeSpec): Mesh {
  const b = new Bake(), N = o.neck;
  b.add(puff(o.shape, 0.075, 0.03), o.color, [0, 0, 0], [0, 0, 0], 0.18).add(puff(o.shape.map(([x, y]): [number, number] => [x * 0.6 - 0.01, y * 0.52 - 0.02]), 0.02, 0.006), o.guard, [0, 0, 0.038], [0, 0, 0], 0.3);
  b.add(box(N, 0.05, 0.035, 0.014), '#7a4a2a', [0.08 + N / 2, 0, 0.03], [0, 0, 0], 0.5).add(box(N, 0.052, 0.01, 0.004), '#2a1a16', [0.08 + N / 2, 0, 0.05], [0, 0, 0], 0.45);
  for (let i = 1; i < 11; i++) b.add(box(0.005, 0.052, 0.006, 0.002), GOLD, [0.08 + N * (1 - Math.pow(0.9, i)) * 1.45, 0, 0.056], [0, 0, 0], 0.2);
  b.add(puff([[0, 0.028], [0.07, 0.06], [0.16, 0.035], [0.13, -0.01], [0.15, -0.05], [0.05, -0.045], [0, -0.028]], 0.03, 0.012), o.color, [0.075 + N, 0, 0.028], [0, 0, 0], 0.2);
  for (let i = 0; i < o.str; i++) {
    const y = (i - (o.str - 1) / 2) * (0.04 / (o.str - 1));
    b.add(cyl(0.0016, N + 0.27, 6), STEEL, [(N - 0.05) / 2, y, 0.066], [0, 0, Math.PI / 2], 0.2).add(sph(0.011, 0.011, 0.011, 10), GOLD, [0.115 + N + (i % 3) * 0.035, i % 2 ? 0.066 : -0.058, 0.028], [0, 0, 0], 0.2);
  }
  for (const x of [0.0, -0.075]) b.add(box(0.026, 0.075, 0.02, 0.007), BLK, [x, 0, 0.052], [0, 0, 0], 0.3);
  b.add(box(0.03, 0.09, 0.02, 0.007), STEEL, [-0.145, 0, 0.05], [0, 0, 0], 0.15);
  for (const [x, y] of [[-0.12, -0.1], [-0.06, -0.12]]) b.add(cyl(0.015, 0.02, 14), GOLD, [x, y, 0.046], [Math.PI / 2, 0, 0], 0.2);
  return b.mesh();
}

/** A guitar or bass on a strap: the left hand frets the root, the right hand strums the pattern. */
function strapped(o: AxeSpec): Instrument {
  const group = new Group();
  const g = axe(o);
  g.scale.setScalar(o.size);
  group.add(g, new Bake().add(pipe(o.strap, 0.014), o.guard, [0, 0, 0], [0, 0, 0], 0.7).mesh());
  const M = new Matrix4();
  const grip = [new Vector3(), new Vector3()];
  const fret = (k: number): number => 0.24 + ((k * 7) % 5) * 0.055;
  const play: Instrument = {
    group,
    grip,
    song: newSong(),
    pre(chest, Q1) {
      const { song } = play;
      group.position.copy(chest);
      group.quaternion.copy(Q1);
      const e = around((t) => on(CHARTS[song.mood][o.part], t), song.s);
      const kick = Math.exp(-e.since * 1.2) * 0.03;
      g.position.set(o.at[0], o.at[1] - kick * 0.4, o.at[2]);
      g.rotation.set(-0.12, -0.1, o.tilt + kick);
      M.compose(g.position, g.quaternion, g.scale);
      const from = fret(rootOf(song.mood, song.s - 1.2));
      const x = from + (fret(rootOf(song.mood, song.s)) - from) * ease(mod(song.s, 16) / 1.2);
      const put = (v: Vector3, a: number, b: number, c: number): Vector3 =>
        v.set(a, b, c).applyMatrix4(M).applyQuaternion(Q1).add(chest);
      put(grip[0], x + 0.012 * Math.exp(-e.since), 0.05, 0.045);
      put(grip[1], -0.03, strum(e, o.swing) + 0.055, 0.1);
    },
  };
  return play;
}

// prettier-ignore
export const INSTRUMENTS: Record<Part, () => Instrument> = {
  guitar: () => strapped({ part: 'g', str: 6, neck: 0.5, size: 0.95, swing: 0.075, tilt: 0.36, at: [0.02, -0.3, 0.215], color: '#ff5a3c', guard: '#fff4dc',
    shape: [[0.13, 0.05], [0.2, 0.17], [0.09, 0.15], [-0.03, 0.13], [-0.15, 0.2], [-0.27, 0.13], [-0.22, 0.0], [-0.3, -0.13], [-0.17, -0.19], [-0.04, -0.14], [0.07, -0.17], [0.17, -0.12], [0.12, -0.04]],
    strap: [[-0.2, -0.33, 0.2], [-0.05, -0.12, 0.185], [0.08, 0.02, 0.09], [0.1, 0.035, -0.05], [0.0, -0.12, -0.18], [-0.16, -0.28, -0.12]] }),
  bass: () => strapped({ part: 'b', str: 4, neck: 0.64, size: 1, swing: 0.03, tilt: 0.3, at: [0.0, -0.31, 0.25], color: '#2f6bff', guard: '#ffe23b',
    shape: [[0.14, 0.04], [0.22, 0.12], [0.12, 0.17], [-0.05, 0.14], [-0.2, 0.18], [-0.31, 0.06], [-0.29, -0.1], [-0.16, -0.18], [0.0, -0.14], [0.13, -0.17], [0.2, -0.1], [0.13, -0.04]],
    strap: [[-0.22, -0.34, 0.25], [-0.06, -0.12, 0.225], [0.12, 0.02, 0.11], [0.14, 0.04, -0.06], [0.0, -0.12, -0.22], [-0.2, -0.3, -0.15]] }),
  drums: () => {
    const group = new Group(), b = new Bake(), T = '#12b5a6', CR = '#fff4dc';
    b.add(box(2.15, 0.3, 1.75, 0.04), '#241a2b', [0, -0.155, 0.3], [0, 0, 0], 0.7).add(box(2.17, 0.035, 1.77, 0.015), '#ffe23b', [0, -0.03, 0.3], [0, 0, 0], 0.4);
    const drum = (x: number, y: number, z: number, r: number, h: number, rx = 0, rz = 0): void => { const E = new Euler(rx, 0, rz), at = (d: number): Triple => new Vector3(0, d, 0).applyEuler(E).add(new Vector3(x, y, z)).toArray(), R: Triple = [rx, 0, rz];
      b.add(cyl(r, h), T, at(-h / 2), R, 0.2).add(cyl(r * 0.97, 0.012), CR, at(0.004), R, 0.6); for (const d of [0, -h]) b.add(tor(r, 0.013), GOLD, at(d), [rx + Math.PI / 2, 0, rz], 0.15); };
    drum(0.24, 0.6, 0.5, 0.165, 0.13, 0.05); drum(0.2, 0.86, 0.78, 0.145, 0.19, -0.3); drum(-0.17, 0.86, 0.78, 0.155, 0.2, -0.3); drum(-0.56, 0.56, 0.52, 0.2, 0.34, 0, 0);
    const leg = (x: number, z: number, y0: number, y1: number, dx = 0): Bake => b.add(pipe([[x, y0, z], [x + dx / 2, (y0 + y1) / 2, z], [x + dx, y1, z]], 0.011), STEEL, [0, 0, 0], [0, 0, 0], 0.15);
    leg(0.24, 0.5, 0, 0.48); leg(-0.72, 0.5, 0, 0.4); leg(-0.42, 0.62, 0, 0.4); leg(-0.8, 0.78, 0, 1.08, 0.14); leg(0.82, 0.8, 0, 1.22, -0.14); leg(0.62, 0.52, 0, 0.8);
    for (const x of [-0.8, 0.82, 0.62, 0.24]) b.add(cone(0.12, 0.1, 5), BLK, [x, 0.05, x === 0.24 || x === 0.62 ? 0.5 : 0.79], [0, 0, 0], 0.4);
    b.add(cyl(0.2, 0.08), '#e8452c', [0, 0.26, -0.02], [0, 0, 0], 0.7).add(cyl(0.03, 0.24), STEEL, [0, 0.12, -0.02], [0, 0, 0], 0.2);
    group.add(b.mesh());
    const kb = new Bake(); kb.add(cyl(0.33, 0.34), T, [0, 0, -0.17], [Math.PI / 2, 0, 0], 0.2).add(cyl(0.315, 0.016), CR, [0, 0, 0.004], [Math.PI / 2, 0, 0], 0.55); for (const z of [0, -0.34]) kb.add(tor(0.33, 0.018), GOLD, [0, 0, z], [0, 0, 0], 0.15);
    kb.add(tor(0.2, 0.012), '#ff2e93', [0, 0, 0.014], [0, 0, 0], 0.3); for (let i = 0; i < 9; i++) { const a = (i / 9) * 6.283; kb.add(cone(0.03, i % 2 ? 0.1 : 0.15, 4), '#ff2e93', [Math.cos(a) * 0.09, Math.sin(a) * 0.09, 0.014], [0, 0, a - Math.PI / 2], 0.3); }
    const kick = kb.mesh(); kick.position.set(0, 0.35, 1.02); group.add(kick);
    const plate = (x: number, y: number, z: number, r: number) => { const c = new Bake(); c.add(lathe([[0.001, 0.03], [r * 0.2, 0.022], [r * 0.24, 0.008], [r * 0.7, -0.006], [r, -0.022]]), GOLD, [0, 0, 0], [0, 0, 0], 0.16).add(sph(0.016), BLK, [0, 0.036, 0], [0, 0, 0], 0.4); const m = c.mesh(); m.position.set(x, y, z); group.add(m); return m; };
    const ride = plate(-0.66, 1.1, 0.78, 0.26), crash = plate(0.68, 1.24, 0.8, 0.24); plate(0.62, 0.82, 0.52, 0.16); plate(0.62, 0.8, 0.52, 0.16).rotation.x = Math.PI;
    const D: Record<Drum, Triple> = { snare: [0.22, 0.62, 0.5], tomA: [0.18, 0.9, 0.74], tomB: [-0.16, 0.9, 0.74], floor: [-0.52, 0.58, 0.5], ride: [-0.56, 1.1, 0.66], crash: [0.56, 1.22, 0.7] };
    const sticks = [0, 1].map(() => { const s = new Bake(); s.add(cyl(0.0165, 0.42, 10), '#f0c98a', [0, 0.21, 0], [0, 0, 0], 0.5).add(sph(0.024, 0.032, 0.024, 12), '#f0c98a', [0, 0.42, 0], [0, 0, 0], 0.5); const m = s.mesh(); group.add(m); return m; }), tips = [new Vector3(), new Vector3()];
    const grip = [new Vector3(), new Vector3()];
    const play: Instrument = { group, grip, song: newSong(), pedal: 0, pre() {
      const { song } = play;
      for (const h of [0, 1] as const) {
        const e = around((t) => drumHit(song.mood, t, h), song.s), a = D[e.a || (h ? 'ride' : 'snare')], z = e.b ? D[e.b] : a, u = ease((e.since - 0.3) / Math.max(0.2, e.n - e.p - 0.6)), l = lift(e);
        tips[h].set(a[0] + (z[0] - a[0]) * u, a[1] + (z[1] - a[1]) * u + l * 0.24, a[2] + (z[2] - a[2]) * u - l * 0.06);
        const back = new Vector3((h ? -0.3 : 0.3) - tips[h].x, 0, 0.05 - tips[h].z).normalize(); grip[h].copy(tips[h]).addScaledVector(back, 0.3); grip[h].y += 0.05 + l * 0.1;
        const c = h ? ride : crash, id = h ? 'ride' : 'crash', w = e.a === id ? Math.exp(-e.since * 0.35) : 0; c.rotation.set(0.16 + 0.16 * w * Math.cos(e.since * 2.6), 0, (h ? -1 : 1) * 0.12);
      }
      const k = around((t) => on(CHARTS[song.mood].k, t), song.s), q = 1 + 0.045 * Math.max(Math.exp(-k.since * 1.4), song.pulse); kick.scale.set(q, q, 1); play.pedal = lift(k, 1, 0.7);
    }, post(ends) { sticks.forEach((m, h) => { const d = tips[h].clone().sub(ends[h]).normalize(); m.position.copy(ends[h]).addScaledVector(d, -0.07); m.quaternion.setFromUnitVectors(UP, d); m.scale.setScalar((tips[h].distanceTo(ends[h]) + 0.07) / 0.435); }); } };
    return play;
  },
  keys: () => {
    const group = new Group(), b = new Bake(), y = 0.86, z = 0.5;
    const t = (g: BufferGeometry, c: string, at: Triple, rot: Triple, r: number): Bake => b.add(g, c, at, rot, r);
    t(box(1.06, 0.1, 0.34, 0.03), '#ff3d7f', [0, y, z], [0.2, 0, 0], 0.25).add(box(0.98, 0.02, 0.17, 0.006), BLK, [0, y + 0.047, z - 0.075], [0.2, 0, 0], 0.4);
    for (let i = 0; i < 21; i++) t(box(0.042, 0.022, 0.15, 0.005), '#fbf7ee', [(i - 10) * 0.0455, y + 0.063, z - 0.075], [0.2, 0, 0], 0.25);
    for (let i = 0; i < 20; i++) if (![2, 6].includes(i % 7)) t(box(0.024, 0.024, 0.09, 0.006), BLK, [(i - 9.5) * 0.0455, y + 0.073, z - 0.045], [0.2, 0, 0], 0.2);
    for (let i = 0; i < 7; i++) t(cyl(0.017, 0.03, 16), i % 3 ? '#ffd021' : '#6affc4', [-0.4 + i * 0.075, y + 0.03, z + 0.09], [0.2, 0, 0], 0.25);
    t(box(0.26, 0.018, 0.07, 0.006), '#6affc4', [0.32, y + 0.022, z + 0.09], [0.2, 0, 0], 0.15);
    for (const s of SIDES) t(pipe([[s * 0.42, 0.02, z + 0.06], [0, 0.42, z + 0.06], [-s * 0.42, y - 0.06, z + 0.06]], 0.018), STEEL, [0, 0, 0], [0, 0, 0], 0.15).add(box(0.06, 0.035, 0.42, 0.014), BLK, [s * 0.42, 0.018, z + 0.02], [0, 0, 0], 0.5);
    group.add(b.mesh());
    const grip = [new Vector3(), new Vector3()];
    const play: Instrument = { group, grip, song: newSong(), pre() {
      const { song } = play;
      const P = CHARTS[song.mood], e = around((q) => on(P.c, q), song.s), x = (q: number): number => 0.2 + mod(rootOf(song.mood, q), 12) * 0.018;
      grip[0].set(x(song.s - 1) + (x(song.s) - x(song.s - 1)) * ease(mod(song.s, 16)), y + 0.12 + 0.1 * lift(e, 2.4, 1.1), z - 0.12);
      const m = around((q) => P.m[mod(q, 16)] || null, song.s), nx = (v: number | null): number => -0.08 - (v || 12) * 0.013, u = ease((m.since - 0.2) / Math.max(0.2, m.n - m.p - 0.4));
      grip[1].set(nx(m.a) + (nx(m.b) - nx(m.a)) * u, y + 0.12 + 0.075 * lift(m, 1, 0.8), z - 0.11);
    } };
    return play;
  },
  mic: () => {
    const group = new Group(), b = new Bake(), h = 1.36;
    b.add(lathe([[0.001, 0.035], [0.05, 0.034], [0.15, 0.018], [0.165, 0.004], [0.16, 0]]), BLK, [0, 0, 0], [0, 0, 0], 0.35).add(cyl(0.012, h), STEEL, [0, h / 2, 0], [0, 0, 0], 0.12).add(cyl(0.02, 0.1), '#ffb21a', [0, h * 0.62, 0], [0, 0, 0], 0.2);
    b.add(cap(0.024, 0.11), BLK, [0, h + 0.03, -0.045], [-0.95, 0, 0], 0.3).add(sph(0.042, 0.042, 0.042), STEEL, [0, h + 0.075, -0.105], [0, 0, 0], 0.25).add(tor(0.041, 0.006), '#ffb21a', [0, h + 0.07, -0.098], [0.6, 0, 0], 0.2);
    const m = b.mesh(); m.position.set(0.02, 0, 0.44); group.add(m);
    const hold = new Vector3();
    const play: Instrument = { group, grip: [hold, null], song: newSong(), open: 0, pre() {
      const { song } = play;
      const st = mod(song.s, 32), n = CHARTS[song.mood].v.find(([a, l]) => st >= a && st < a + l); play.open = n ? song.voice * Math.min(1, (st - n[0]) / 0.5, (n[0] + n[1] - st) / 0.7) : 0;
      m.rotation.set(-0.05, 0, 0.05 * Math.sin((song.s / 8) * Math.PI)); hold.set(0, 1.12, 0.06).applyEuler(m.rotation).add(m.position); hold.z -= 0.05; hold.x += 0.04;
    } };
    return play;
  },
  congas: () => {
    const group = new Group(), b = new Bake(), top = 0.5;
    for (const [s, c, r] of [[1, '#ff7059', 0.135], [-1, '#6b3df0', 0.15]] as [number, string, number][]) {
      const x = s * 0.17, z = 0.47;
      b.add(lathe([[r * 0.62, 0.02], [r * 0.7, 0.1], [r * 1.08, 0.3], [r * 1.02, 0.44], [r * 0.96, top]]), c, [x, 0, z], [0, 0, 0], 0.22).add(cyl(r * 0.97, 0.014), '#fff4dc', [x, top, z], [0, 0, 0], 0.6).add(tor(r, 0.014), GOLD, [x, top - 0.015, z], [Math.PI / 2, 0, 0], 0.15).add(tor(r * 1.06, 0.009), GOLD, [x, 0.3, z], [Math.PI / 2, 0, 0], 0.15).add(tor(r * 0.62, 0.02), BLK, [x, 0.02, z], [Math.PI / 2, 0, 0], 0.5);
      for (let i = 0; i < 6; i++) b.add(cyl(0.006, 0.15, 8), GOLD, [x + Math.cos(i * 1.047) * r * 1.07, top - 0.09, z + Math.sin(i * 1.047) * r * 1.07], [0, 0, 0], 0.15);
    }
    group.add(b.mesh());
    const grip = [new Vector3(), new Vector3()];
    const play: Instrument = { group, grip, song: newSong(), pre() {
      const { song } = play;
      const f = (h: number) => (t: number): boolean => on(CHARTS[song.mood].p, t) && mod([...CHARTS[song.mood].p.slice(0, mod(t, 16))].filter((c) => c === 'x').length, 2) === h;
      for (const h of [0, 1]) { const e = around(f(h), song.s); grip[h].set((h ? -1 : 1) * 0.16, top + 0.07 + 0.2 * lift(e), 0.41); }
    } };
    return play;
  },
};

/** The move each instrument is played with. */
export const PLAYER_MOVE: Record<Part, string> = {
  guitar: 'rock',
  bass: 'nod',
  drums: 'sit',
  keys: 'keys',
  mic: 'sing',
  congas: 'tap',
};
