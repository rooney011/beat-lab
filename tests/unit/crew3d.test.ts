import { describe, expect, it } from 'vitest';
import { CREW_COUNT } from '../../src/config/dims';
import { INSTRUMENTS, PLAYER_MOVE, around, drumHit } from '../../src/render/crew3d/band';
import { CAST } from '../../src/render/crew3d/cast';
import { Figure } from '../../src/render/crew3d/figure';
import { CAST_IDS, LINES, dancerOrder, dancerSlots } from '../../src/render/crew3d/lineup';
import {
  CH,
  MOVES,
  REST_POSE,
  ROUTINES,
  flip,
  moveAt,
  sample,
  starAt,
  type DancerRole,
} from '../../src/render/crew3d/moves';
import type { MoodId } from '../../src/types';

const MOODS: MoodId[] = ['hype', 'grit', 'dreamy', 'brooding'];
const role = (mood: MoodId, me = 0): DancerRole => ({
  mood,
  me,
  slot: me,
  sig: CAST[me].sig,
  solo: CAST[me].solo,
  stars: [0, 1, 2],
});

describe('crew moves', () => {
  it('every move gives full, finite poses and repeats after its length', () => {
    for (const [id, m] of Object.entries(MOVES)) {
      for (let b = 0; b < m.len; b += 0.125) {
        const v = m.at(b);
        expect(v, id).toHaveLength(REST_POSE.length);
        expect(v.every(Number.isFinite), `${id} at ${b}`).toBe(true);
        const again = m.at(b + m.len);
        v.forEach((x, i) => expect(again[i], `${id} channel ${i}`).toBeCloseTo(x, 6));
      }
    }
  });

  it('mirroring a pose twice gives it back', () => {
    const v = MOVES.running.at(0.3);
    expect(flip(flip(v))).toEqual(v);
  });

  it('routines, signatures and solos only name moves that exist', () => {
    for (const r of Object.values(ROUTINES))
      for (const id of r.plan) if (id !== 'sig' && id !== 'cypher') expect(MOVES[id], id).toBeDefined();
    for (const c of CAST)
      for (const id of [c.sig, ...c.solo, PLAYER_MOVE[c.plays]]) expect(MOVES[id], id).toBeDefined();
  });

  it('at most one dancer is on the floor at a time', () => {
    for (const mood of MOODS)
      for (let ph = 0; ph < 64; ph += 0.5) {
        const down = [0, 1, 2, 3].filter((me) => MOVES[moveAt(ph, role(mood, me))[0]].floor);
        expect(down.length).toBeLessThanOrEqual(1);
        if (down.length) expect(down[0]).toBe(starAt(ph, role(mood)));
      }
  });

  it('poses are aimed ahead of the beat, by the lag of the springs', () => {
    const at: number[] = [];
    sample(4, 120, (ph) => (at.push(ph), ['twostep', ph]));
    expect(at[1] - 4).toBeCloseTo((1.44 / MOVES.twostep.stiff) * 2, 6);
  });
});

describe('crew line-ups', () => {
  it('shuffles the same way every time for a song, and includes everyone', () => {
    expect(dancerOrder('a')).toEqual(dancerOrder('a'));
    expect([...dancerOrder('a')].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    const looks = new Set(['a', 'b', 'c', 'd', 'e'].map((k) => dancerOrder(k).join()));
    expect(looks.size).toBeGreaterThan(2);
  });

  it('has a place for every dancer the looks ask for, and matches the cast', () => {
    for (const [desk, phone] of CREW_COUNT) {
      expect(dancerSlots(false).length).toBeGreaterThanOrEqual(desk);
      expect(dancerSlots(true).length).toBeGreaterThanOrEqual(phone);
    }
    expect(CAST.map((c) => c.id)).toEqual([...CAST_IDS]);
    expect(LINES.full.play).toHaveLength(6);
    expect(LINES.mix.stars.some((s) => LINES.mix.play.includes(s))).toBe(false);
  });
});

describe('band', () => {
  it('finds the notes either side of a position', () => {
    const e = around((s) => s % 4 === 0, 5.5);
    expect([e.p, e.n, e.since, e.to]).toEqual([4, 8, 1.5, 2.5]);
  });

  it('a tom fill ends every two bars, one hand at a time', () => {
    for (const m of MOODS)
      for (let s = 28; s < 32; s++) expect([drumHit(m, s, 0), drumHit(m, s, 1)].filter(Boolean)).toHaveLength(1);
  });

  it('all six figures dance and play without a broken pose', () => {
    for (const S of CAST) {
      const f = new Figure(S);
      f.equip(INSTRUMENTS[S.plays]());
      for (const [id, m] of Object.entries(MOVES)) {
        f.setPlaying(m.band);
        for (let b = 0; b < m.len; b += 0.5) {
          const pose = m.at(b);
          pose[CH.FOOT_R_HEEL] += 0.1;
          f.play!.song.s = b * 4;
          f.snap(pose);
          f.apply(b);
          let low = Infinity;
          f.body.traverse((o) => {
            const { x, y, z } = o.position;
            if (!Number.isFinite(x + y + z)) throw new Error(`${S.id} ${id} at ${b}`);
            if (o.parent === f.body && o !== f.play!.group) low = Math.min(low, y);
          });
          expect(low, `${S.id} ${id} at ${b}`).toBeGreaterThan(-0.05);
        }
      }
    }
  });
});
