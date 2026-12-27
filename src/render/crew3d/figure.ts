/** One posable character: baked parts on bones, lofted limbs, two-bone IK and springs. */
import {
  BufferGeometry,
  Euler,
  Group,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  Quaternion,
  Vector3,
  type BufferAttribute,
} from 'three';
import type { Instrument } from './band';
import type { Character } from './cast';
import { CH, REST_POSE, type Pose } from './moves';
import { Bake, Loft, UP, box, cap, skin, sph, type BodyParts, type Triple } from './shapes';

type Skin = Mesh<BufferGeometry, MeshPhysicalMaterial>;

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
const turn = (x: number, y: number, z: number): Quaternion => new Quaternion().setFromEuler(new Euler(x, y, z, 'YXZ'));
/** Orientation whose Y axis is `y`, with Z as close as possible to the given (perpendicular) `z`. */
const basis = (y: Vector3, z: Vector3): Quaternion =>
  new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(new Vector3().crossVectors(y, z), y, z));

/** Two-bone IK: fills the middle joint and the bend normal, and pulls `end` in when it is out of reach. */
function ik(a: Vector3, end: Vector3, l1: number, l2: number, pole: Vector3, mid: Vector3, nrm: Vector3): void {
  const d = new Vector3().subVectors(end, a);
  const max = (l1 + l2) * 0.992;
  let D = d.length();
  if (D > max) {
    d.multiplyScalar(max / D);
    end.copy(a).add(d);
    D = max;
  }
  D = Math.max(D, Math.abs(l1 - l2) + 0.02);
  d.normalize();
  const x = (l1 * l1 - l2 * l2 + D * D) / (2 * D);
  const h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  const p = pole.clone().addScaledVector(d, -pole.dot(d)).normalize();
  mid.copy(a).addScaledVector(d, x).addScaledVector(p, h);
  nrm.crossVectors(d, p).normalize();
}

/** An open hand with a morph target for the closed fist. */
function handGeo(color: string, s: number, tip = color): BufferGeometry {
  const make = (curl: number): BufferGeometry => {
    const b = new Bake();
    b.add(box(0.085 * s, 0.1 * s, 0.05 * s, 0.024 * s), color, [0, -0.045 * s, 0]);
    for (let f = 0; f < 3; f++) {
      const x = (f - 1) * 0.029 * s;
      const a = curl * 1.5;
      const a2 = a * 2.05;
      const y0 = -0.09 * s;
      const l = 0.045 * s;
      const y1 = y0 - Math.cos(a) * l;
      const z1 = Math.sin(a) * l;
      b.add(cap(0.0165 * s, l * 0.8), color, [x, (y0 + y1) / 2, z1 / 2], [-a, 0, 0]);
      b.add(
        cap(0.0155 * s, l * 0.7),
        tip,
        [x, y1 - Math.cos(a2) * l * 0.45, z1 + Math.sin(a2) * l * 0.45],
        [-a2, 0, 0],
      );
    }
    b.add(
      cap(0.017 * s, 0.045 * s),
      color,
      [0.052 * s - curl * 0.014 * s, -0.05 * s, 0.014 * s + curl * 0.02 * s],
      [-0.5 * curl, 0, 0.55 - curl * 0.75],
    );
    return b.geo();
  };
  const g = make(0.12);
  const fist = make(1);
  g.morphAttributes.position = [fist.attributes.position as BufferAttribute];
  g.morphAttributes.normal = [fist.attributes.normal as BufferAttribute];
  return g;
}

/** Mirror a hand in x (and its triangle winding) so the thumb is on the other side. */
function mirror(g: BufferGeometry): void {
  const lists = [
    g.attributes.position,
    g.attributes.normal,
    g.morphAttributes.position![0],
    g.morphAttributes.normal![0],
  ];
  for (const a of lists) for (let i = 0; i < a.count; i++) a.setX(i, -a.getX(i));
  const ix = g.index!.array;
  for (let i = 0; i < ix.length; i += 3) [ix[i], ix[i + 1]] = [ix[i + 1], ix[i]];
}

export class Figure {
  /** Stage position and facing. */
  readonly root = new Group();
  readonly body = new Group();
  /** The instrument, shown and followed only while `playing`. */
  playing = false;
  play: Instrument | null = null;
  private readonly bones: Partial<Record<keyof BodyParts, Group>> = {};
  private readonly head: Group;
  private readonly chest: Group;
  private readonly feet: Group[];
  private readonly spin: Skin[];
  private readonly hands: { g: Group; m: Skin }[];
  private readonly torso: Loft[];
  private readonly arms: Loft[];
  private readonly legs: Loft[];
  private readonly mouth: Skin | null = null;
  private readonly cur = Float32Array.from(REST_POSE);
  private readonly vel = new Float32Array(REST_POSE.length);

  constructor(readonly S: Character) {
    this.root.add(this.body);
    const parts: BodyParts = {
      head: new Bake(),
      eyes: new Bake(),
      chest: new Bake(),
      hip: new Bake(),
      footL: new Bake(),
      footR: new Bake(),
    };
    S.build(parts);
    const bone = (k: keyof BodyParts, parent: Group): Group => {
      const g = new Group();
      if (!parts[k].empty) g.add(parts[k].mesh());
      parent.add(g);
      this.bones[k] = g;
      return g;
    };
    this.head = bone('head', this.body);
    this.chest = bone('chest', this.body);
    this.feet = [bone('footL', this.body), bone('footR', this.body)];
    bone('hip', this.body);
    bone('eyes', this.head).position.set(...S.eyeAt);
    this.spin = (S.spin ?? []).map((q) => {
      const b = new Bake();
      q.build(b);
      const m = b.mesh();
      m.position.set(...q.at);
      this.head.add(m);
      return m;
    });
    this.hands = [1, -1].map((s) => {
      const geo = handGeo(S.hand, S.handS, S.handTip);
      if (s < 0) mirror(geo);
      const m = skin(geo);
      const g = new Group();
      g.add(m);
      this.body.add(g);
      return { g, m };
    });
    const loft = (rows: Character['arm'], seg?: number): Loft => {
      const l = new Loft(rows, seg);
      this.body.add(l.mesh);
      return l;
    };
    this.torso = S.torso.map((rows) => loft(rows, 28));
    this.arms = [loft(S.arm), loft(S.arm)];
    this.legs = [loft(S.leg, 22), loft(S.leg, 22)];
    if (S.mouthAt) {
      const O: Triple = [0, 0, 0];
      const b = new Bake()
        .add(sph(0.034, 0.032, 0.02), '#3a0716', O, O, 0.3)
        .add(sph(0.022, 0.012, 0.014), '#ff7a9c', [0, -0.016, 0.01], O, 0.3);
      this.mouth = b.mesh();
      this.mouth.position.set(...S.mouthAt);
      this.mouth.visible = false;
      this.head.add(this.mouth);
    }
  }

  /** Give the figure an instrument (kept hidden until it plays). */
  equip(i: Instrument): void {
    this.play = i;
    i.group.visible = false;
    this.body.add(i.group);
  }

  setPlaying(on: boolean): void {
    this.playing = on && !!this.play;
    if (this.play) this.play.group.visible = this.playing;
  }

  /** Springs chase the choreography: smooth blends between moves and a little overshoot on hits. */
  chase(target: Pose, dt: number, stiff: number): void {
    const c = this.cur;
    const v = this.vel;
    const span = Math.min(dt, 0.1);
    const n = Math.max(1, Math.ceil(span / 0.006));
    const h = span / n;
    const full = Math.PI * 2;
    // Turns are chased to the nearest whole revolution, so a finished spin does not unwind.
    const near = (i: number): number => target[i] + Math.round((c[i] - target[i]) / full) * full;
    const goalTurn = near(CH.TURN);
    const goalRoll = near(CH.ROLL);
    for (let s = 0; s < n; s++)
      for (let i = 0; i < c.length; i++) {
        const T = i === CH.TURN ? goalTurn : i === CH.ROLL ? goalRoll : target[i];
        v[i] += (stiff * stiff * (T - c[i]) - 1.44 * stiff * v[i]) * h;
        c[i] += v[i] * h;
      }
  }

  snap(target: Pose): void {
    this.cur.set(target);
    this.vel.fill(0);
  }

  /** Pose every part from the current springs. `time` (seconds) drives blinking and spinning parts. */
  apply(time: number, blinkSeed = 0): void {
    const S = this.S;
    const q = this.cur;
    const L = S.L;
    const A = S.A;
    this.body.position.set(q[2] * L, Math.max(0, q[CH.JUMP]) * L, q[3] * L);
    this.body.rotation.y = q[CH.TURN];
    const half = L * 0.5;
    const ank = S.ank;
    const pel = new Vector3(q[4] * L, ank + L * (0.985 + q[CH.HIP_Y]), q[6] * L);
    const Q0 = turn(q[7], q[8], q[9]).multiply(turn(0, q[CH.ROLL], 0));
    const air = clamp01(q[CH.FLOOR]);
    // Feet first: the pelvis is lowered until both planted feet can be reached.
    const feet = [28, 33].map((o, i) => {
      const s = i ? -1 : 1;
      const yaw = q[o + 3] * s;
      const th = q[o + 4];
      const f = new Vector3(s * (S.hw * 0.7 + q[o] * L), 0, q[o + 2] * L);
      const d = th > 0 ? S.ball : -S.heel;
      const a = Math.max(-0.7, Math.min(1.15, th));
      // Heel up pivots on the ball, toe up pivots on the heel.
      const back = d - (d * Math.cos(a) - ank * Math.sin(a));
      f.addScaledVector(new Vector3(Math.sin(yaw), 0, Math.cos(yaw)), back);
      f.y = Math.max(0, q[o + 1]) * L + ank * Math.cos(a) + d * Math.sin(a);
      return { s, yaw, a, f, o, planted: 1 - Math.min(1, Math.max(0, q[o + 1]) * 4) };
    });
    const hipAt = (s: number): Vector3 => new Vector3(s * S.hw, -0.01, 0).applyQuaternion(Q0).add(pel);
    if (q[CH.JUMP] < 0.02)
      for (const F of feet) {
        const h = hipAt(F.s);
        const dx = Math.hypot(h.x - F.f.x, h.z - F.f.z);
        const m = L * 0.985;
        const top = F.f.y + Math.sqrt(Math.max(0.01, m * m - dx * dx));
        if (h.y > top) pel.y -= (h.y - top) * F.planted * (1 - air);
      }
    const Q1 = Q0.clone().multiply(turn(q[10], q[11], q[12]));
    const u0 = UP.clone().applyQuaternion(Q0);
    const u1 = UP.clone().applyQuaternion(Q1);
    const chest = pel
      .clone()
      .addScaledVector(u0, S.T * 0.5)
      .addScaledVector(u1, S.T * 0.5);
    const QH = Q1.clone().multiply(turn(q[13], q[14], q[15]));
    const hd = chest.clone().addScaledVector(u1, S.neck);
    const uh = UP.clone().applyQuaternion(QH);
    // Floor contact: whichever of hips, back, head or crown is lowest carries the body.
    const low = Math.min(pel.y - S.rad[0], chest.y - u1.y * 0.08 - S.rad[1], hd.y - S.rad[2], hd.y + uh.y * S.rad[3]);
    if (low < 0) for (const p of [pel, chest, hd]) p.y -= low;
    this.bones.hip!.position.copy(pel);
    this.bones.hip!.quaternion.copy(Q0);
    this.chest.position.copy(chest);
    this.chest.quaternion.copy(Q1);
    this.head.position.copy(hd);
    this.head.quaternion.copy(QH);
    const mixQ = new Quaternion();
    for (const t of this.torso)
      t.update((t, o, X, Z) => {
        const u = clamp01(t);
        const u2 = u * u;
        const u3 = u2 * u;
        o.set(0, 0, 0)
          .addScaledVector(pel, 2 * u3 - 3 * u2 + 1)
          .addScaledVector(u0, (u3 - 2 * u2 + u) * S.T)
          .addScaledVector(chest, 3 * u2 - 2 * u3)
          .addScaledVector(u1, (u3 - u2) * S.T);
        if (t < 0) o.addScaledVector(u0, t * S.T);
        else if (t > 1) o.addScaledVector(u1, (t - 1) * S.T);
        mixQ.slerpQuaternions(Q0, Q1, u2 * (3 - 2 * u));
        X.set(1, 0, 0).applyQuaternion(mixQ);
        Z.set(0, 0, 1).applyQuaternion(mixQ);
      });
    feet.forEach((F, i) => {
      const { o, s } = F;
      const h = hipAt(s);
      const knee = new Vector3();
      const n = new Vector3();
      const end = F.f.clone();
      const pole = new Vector3(s * 0.22, 0, 1).applyAxisAngle(UP, q[8] * 0.5 + F.yaw * 0.6);
      // On the floor or upside down, legs are posed from the pelvis instead of the ground.
      if (air > 0) {
        const free = new Vector3(s * (S.hw * 0.7 + q[o] * L), q[o + 1] * L, q[o + 2] * L);
        end.lerp(free.applyQuaternion(Q0).add(pel), air);
        pole.lerp(new Vector3(s * 0.3, 0.1, 1).applyQuaternion(Q0), air);
      }
      end.y = Math.max(end.y, 0.05);
      ik(h, end, half, half, pole, knee, n);
      this.limb(this.legs[i], h, knee, end, n);
      const g = this.feet[i];
      g.position.copy(end);
      g.quaternion.copy(turn(F.a, F.yaw, 0));
      if (air > 0) {
        const y = new Vector3().subVectors(knee, end).normalize();
        const z = new Vector3(0, 0.2, 1).applyQuaternion(Q0);
        z.addScaledVector(y, -z.dot(y)).normalize();
        g.quaternion.slerp(basis(y, z).multiply(turn(0.55, 0, 0)), air);
      }
    });
    const play = this.playing ? this.play : null;
    const ends: Vector3[] = [];
    play?.pre(chest, Q1);
    this.hands.forEach(({ g, m }, i) => {
      const o = i ? 22 : 16;
      const s = i ? -1 : 1;
      const t = new Vector3(s * q[o], q[o + 1], q[o + 2]);
      if (t.length() > 0.99) t.setLength(0.99);
      const lift = Math.max(0, t.y) * 0.13 * A;
      const sh = new Vector3(s * (S.sw - lift * 0.35), S.sy + lift, 0).applyQuaternion(Q1).add(chest);
      const end = t.multiplyScalar(A).applyQuaternion(Q1).add(sh);
      const e = q[o + 3];
      const elbow = new Vector3();
      const n = new Vector3();
      const pole = new Vector3(s * (0.55 + e * 0.6), -0.8 + e, -0.45 + e * 0.25).applyQuaternion(Q1);
      const grip = play?.grip[i];
      if (grip) end.copy(grip);
      end.y = Math.max(end.y, 0.05);
      ik(sh, end, A * 0.5, A * 0.5, pole, elbow, n);
      ends.push(end);
      this.limb(this.arms[i], sh, elbow, end, n);
      const dn = new Vector3().subVectors(elbow, end).normalize();
      const z = new Vector3(0, 0.25, 1).applyQuaternion(Q1);
      if (Math.abs(z.dot(dn)) > 0.8) z.set(0, 1, 0).applyQuaternion(Q1);
      z.addScaledVector(dn, -z.dot(dn)).normalize();
      g.position.copy(end);
      g.quaternion.copy(basis(dn, z)).multiply(turn(-q[o + 4], 0, 0));
      m.morphTargetInfluences![0] = clamp01(q[o + 5]);
    });
    play?.post?.(ends);
    if (this.mouth) {
      const open = play?.open ?? 0;
      this.mouth.visible = open > 0.05;
      this.mouth.scale.set(0.8 + open * 0.3, 0.3 + open * 0.9, 1);
    }
    this.bones.eyes!.scale.y = (time + blinkSeed) % 3.7 < 0.14 ? 0.12 : 1;
    for (const m of this.spin) m.rotation.z = -time * 3;
  }

  /** Skin a limb through three joints, rounding the bend. */
  private limb(loft: Loft, a: Vector3, b: Vector3, c: Vector3, n: Vector3): void {
    const w = 0.17;
    const p1 = a.clone().lerp(b, 1 - 2 * w);
    const p2 = b.clone().lerp(c, 2 * w);
    const T = new Vector3();
    loft.update((t, o, X, Z) => {
      if (t < 0.5 - w) {
        o.copy(a).lerp(b, t * 2);
        T.subVectors(b, a);
      } else if (t > 0.5 + w) {
        o.copy(b).lerp(c, t * 2 - 1);
        T.subVectors(c, b);
      } else {
        const u = (t - 0.5 + w) / (2 * w);
        const v = 1 - u;
        o.set(0, 0, 0)
          .addScaledVector(p1, v * v)
          .addScaledVector(b, 2 * u * v)
          .addScaledVector(p2, u * u);
        T.set(0, 0, 0)
          .addScaledVector(p1, -v)
          .addScaledVector(b, v - u)
          .addScaledVector(p2, u);
      }
      X.copy(n);
      Z.crossVectors(n, T.normalize()).normalize();
    });
  }
}
