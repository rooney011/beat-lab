/**
 * Geometry helpers for the 3D ink crew: small primitives, a baker that merges them into one mesh per
 * bone, and a "loft" — a limb re-skinned along a moving curve every frame. Everything shares one vinyl
 * material with per-vertex colour and roughness, so a whole character is about a dozen draw calls.
 */
import {
  BoxGeometry,
  BufferGeometry,
  CapsuleGeometry,
  CatmullRomCurve3,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Float32BufferAttribute,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  Quaternion,
  SphereGeometry,
  SplineCurve,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
} from 'three';

export type Triple = [number, number, number];
/** [t along the limb, x radius, z radius, colour, roughness]. */
export type LimbRow = [number, number, number, string, number];
export type BodyParts = Record<'head' | 'eyes' | 'chest' | 'hip' | 'footL' | 'footR', Bake>;

export const UP = new Vector3(0, 1, 0);
const ZERO: Triple = [0, 0, 0];

function vinyl(): MeshPhysicalMaterial {
  const m = new MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.5,
    clearcoat: 0.35,
    clearcoatRoughness: 0.35,
    side: DoubleSide,
  });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float rough;varying float vRough;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRough=rough;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vRough;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor=vRough;');
  };
  return m;
}
export const VINYL = vinyl();

export function skin(geo: BufferGeometry): Mesh<BufferGeometry, MeshPhysicalMaterial> {
  const m = new Mesh(geo, VINYL);
  m.castShadow = m.receiveShadow = true;
  m.frustumCulled = false;
  return m;
}

/** Segments for a curve of radius r metres: small parts get few, so detail goes where it can be seen. */
const segs = (r: number, max: number, min = 8): number => Math.max(min, Math.min(max, Math.round(7 + r * 95)));

export const sph = (x: number, y = x, z = x, n = segs(Math.max(x, y, z), 28, 9)): BufferGeometry =>
  new SphereGeometry(1, n, Math.max(6, Math.round(n * 0.7))).scale(x, y, z);
export const cap = (r: number, l: number): BufferGeometry => new CapsuleGeometry(r, l, 4, segs(r, 18));
export const tor = (R: number, r: number, arc = Math.PI * 2): BufferGeometry =>
  new TorusGeometry(R, r, segs(r, 12, 6), Math.max(8, Math.round((segs(R, 36, 14) * arc) / (Math.PI * 2))), arc);
export const cone = (r: number, h: number, n = 10): BufferGeometry => new ConeGeometry(r, h, n, 1);
export const cyl = (r: number, h: number, n = segs(r, 32)): BufferGeometry => new CylinderGeometry(r, r, h, n);
export const lathe = (p: [number, number][]): BufferGeometry =>
  new LatheGeometry(new SplineCurve(p.map((a) => new Vector2(a[0], a[1]))).getPoints(p.length * 4), 32);
export const pipe = (p: Triple[], r: number): BufferGeometry =>
  new TubeGeometry(new CatmullRomCurve3(p.map((a) => new Vector3(...a))), 18, r, 7);

/** A rounded box. Grid lines are pushed to the corners so the rounding gets the vertices, not the flats. */
export function box(w: number, h: number, d: number, r: number): BufferGeometry {
  const n = Math.max(w, h, d) > 0.09 ? 5 : 3;
  const g = new BoxGeometry(w, h, d, n, n, n);
  const p = g.attributes.position;
  const m = g.attributes.normal;
  const a = new Vector3();
  const b = new Vector3();
  const hx = w / 2 - r;
  const hy = h / 2 - r;
  const hz = d / 2 - r;
  const e = (v: number, half: number): number => Math.sign(v) * Math.pow(Math.abs(v / half), 0.45) * half;
  const lim = (v: number, l: number): number => Math.max(-l, Math.min(l, v));
  for (let i = 0; i < p.count; i++) {
    a.set(e(p.getX(i), w / 2), e(p.getY(i), h / 2), e(p.getZ(i), d / 2));
    b.set(lim(a.x, hx), lim(a.y, hy), lim(a.z, hz));
    a.sub(b);
    if (a.lengthSq() < 1e-10) a.set(m.getX(i), m.getY(i), m.getZ(i));
    a.normalize();
    m.setXYZ(i, a.x, a.y, a.z);
    p.setXYZ(i, b.x + a.x * r, b.y + a.y * r, b.z + a.z * r);
  }
  return g;
}

/** A pillowy slab from a closed outline: guitar bodies and headstocks. */
export function puff(outline: [number, number][], depth: number, r: number): BufferGeometry {
  const curve = new CatmullRomCurve3(
    outline.map((p) => new Vector3(p[0], p[1], 0)),
    true,
    'centripetal',
  );
  const c = curve.getPoints(72).slice(0, 72);
  const n = c.length;
  const K = 8;
  const pos: number[] = [];
  const ix: number[] = [];
  const area = c.reduce((a, p, i) => a + p.x * c[(i + 1) % n].y - c[(i + 1) % n].x * p.y, 0);
  const sg = area > 0 ? 1 : -1;
  const mid = c.reduce((a, p) => a.add(p), new Vector3()).multiplyScalar(1 / n);
  for (let k = 0; k <= K; k++) {
    const a = -Math.PI / 2 + (k / K) * Math.PI;
    const inset = r * (1 - Math.cos(a));
    c.forEach((p, i) => {
      const t = c[(i + 1) % n]
        .clone()
        .sub(c[(i + n - 1) % n])
        .normalize();
      pos.push(p.x - t.y * sg * inset, p.y + t.x * sg * inset, (Math.sin(a) * depth) / 2);
    });
  }
  for (let k = 0; k < K; k++)
    for (let i = 0; i < n; i++) {
      const a = k * n + i;
      const b = k * n + ((i + 1) % n);
      if (sg > 0) ix.push(a, b, a + n, b, b + n, a + n);
      else ix.push(a, a + n, b, b, a + n, b + n);
    }
  for (const [k, z] of [
    [0, -1],
    [K, 1],
  ]) {
    const m = pos.length / 3;
    pos.push(mid.x, mid.y, (z * depth) / 2);
    for (let i = 0; i < n; i++) {
      const a = k * n + i;
      const b = k * n + ((i + 1) % n);
      if (z * sg > 0) ix.push(m, a, b);
      else ix.push(m, b, a);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(ix);
  g.computeVertexNormals();
  return g;
}

/** Bakes many small shapes into one mesh per bone. */
export class Bake {
  private readonly p: number[] = [];
  private readonly n: number[] = [];
  private readonly c: number[] = [];
  private readonly r: number[] = [];
  private readonly i: number[] = [];

  get empty(): boolean {
    return !this.p.length;
  }

  add(shape: BufferGeometry, color: string, at: Triple = ZERO, rot: Triple = ZERO, rough = 0.5): this {
    const m = new Matrix4().compose(
      new Vector3(...at),
      new Quaternion().setFromEuler(new Euler(...rot)),
      new Vector3(1, 1, 1),
    );
    const g = shape.clone().applyMatrix4(m);
    const base = this.p.length / 3;
    const P = g.attributes.position;
    const N = g.attributes.normal;
    const c = new Color(color);
    for (let i = 0; i < P.count; i++) {
      this.p.push(P.getX(i), P.getY(i), P.getZ(i));
      this.n.push(N.getX(i), N.getY(i), N.getZ(i));
      this.c.push(c.r, c.g, c.b);
      this.r.push(rough);
    }
    const ix = g.index;
    if (ix) for (let i = 0; i < ix.count; i++) this.i.push(base + ix.getX(i));
    return this;
  }

  geo(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.c, 3));
    g.setAttribute('rough', new Float32BufferAttribute(this.r, 1));
    g.setIndex(this.i);
    return g;
  }

  mesh(): Mesh<BufferGeometry, MeshPhysicalMaterial> {
    return skin(this.geo());
  }
}

/** Fills the curve centre and the two cross-section axes at t. */
export type LoftFrame = (t: number, centre: Vector3, X: Vector3, Z: Vector3) => void;

/** A tube re-skinned every frame around a moving curve. */
export class Loft {
  readonly mesh: Mesh<BufferGeometry, MeshPhysicalMaterial>;
  private readonly rows: LimbRow[] = [];
  private readonly ring: [number, number][];

  constructor(
    prof: LimbRow[],
    private readonly seg = 18,
  ) {
    // Extra rows between same-colour rows, on a Catmull-Rom curve, so limbs bend smoothly.
    prof.forEach((a, i) => {
      const b = prof[i + 1];
      this.rows.push(a);
      if (!b || a[3] !== b[3] || b[0] - a[0] < 0.02) return;
      const before = prof[i - 1]?.[3] === a[3] ? prof[i - 1] : a;
      const after = prof[i + 2]?.[3] === a[3] ? prof[i + 2] : b;
      const n = Math.max(2, Math.round((b[0] - a[0]) / 0.045));
      for (let j = 1; j < n; j++) {
        const u = j / n;
        const u2 = u * u;
        const u3 = u2 * u;
        const cr = (k: 1 | 2): number => {
          const m0 = (b[k] - before[k]) * 0.5;
          const m1 = (after[k] - a[k]) * 0.5;
          const v = (2 * u3 - 3 * u2 + 1) * a[k] + (u3 - 2 * u2 + u) * m0 + (3 * u2 - 2 * u3) * b[k] + (u3 - u2) * m1;
          return Math.max(0, v);
        };
        this.rows.push([a[0] + (b[0] - a[0]) * u, cr(1), cr(2), a[3], a[4]]);
      }
    });
    this.ring = Array.from({ length: seg }, (_, i) => {
      const a = (i / seg) * Math.PI * 2;
      return [Math.cos(a), Math.sin(a)];
    });
    const R = this.rows.length;
    const col: number[] = [];
    const rough: number[] = [];
    const ix: number[] = [];
    const c = new Color();
    for (const r of this.rows) {
      c.set(r[3]);
      for (let j = 0; j < seg; j++) {
        col.push(c.r, c.g, c.b);
        rough.push(r[4]);
      }
    }
    for (let i = 0; i < R - 1; i++)
      for (let j = 0; j < seg; j++) {
        const a = i * seg + j;
        const b = i * seg + ((j + 1) % seg);
        ix.push(a, a + seg, b, b, a + seg, b + seg);
      }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(new Float32Array(R * seg * 3), 3));
    g.setAttribute('normal', new Float32BufferAttribute(new Float32Array(R * seg * 3), 3));
    g.setAttribute('color', new Float32BufferAttribute(col, 3));
    g.setAttribute('rough', new Float32BufferAttribute(rough, 1));
    g.setIndex(ix);
    this.mesh = skin(g);
  }

  update(frame: LoftFrame): void {
    const { position, normal } = this.mesh.geometry.attributes;
    const P = position.array;
    let k = 0;
    for (const r of this.rows) {
      frame(r[0], C, X, Z);
      const xx = X.x * r[1];
      const xy = X.y * r[1];
      const xz = X.z * r[1];
      const zx = Z.x * r[2];
      const zy = Z.y * r[2];
      const zz = Z.z * r[2];
      for (const [cs, sn] of this.ring) {
        P[k++] = C.x + xx * cs + zx * sn;
        P[k++] = C.y + xy * cs + zy * sn;
        P[k++] = C.z + xz * cs + zz * sn;
      }
    }
    position.needsUpdate = true;
    this.normals(P, normal.array);
    normal.needsUpdate = true;
  }

  /**
   * Surface normals straight from the grid: across the ring times along the limb. Several times cheaper
   * than three.js's general version, which matters with six figures re-skinned every frame.
   */
  private normals(P: ArrayLike<number>, N: { [i: number]: number }): void {
    const { seg } = this;
    const w = seg * 3;
    const last = this.rows.length - 1;
    for (let i = 0; i <= last; i++) {
      const row = i * w;
      const up = Math.min(last, i + 1) * w;
      const down = Math.max(0, i - 1) * w;
      for (let j = 0; j < seg; j++) {
        const q = j * 3;
        const r = ((j + 1) % seg) * 3;
        const l = ((j + seg - 1) % seg) * 3;
        const vx = P[up + q] - P[down + q];
        const vy = P[up + q + 1] - P[down + q + 1];
        const vz = P[up + q + 2] - P[down + q + 2];
        const ux = P[row + r] - P[row + l];
        const uy = P[row + r + 1] - P[row + l + 1];
        const uz = P[row + r + 2] - P[row + l + 2];
        let nx = vy * uz - vz * uy;
        let ny = vz * ux - vx * uz;
        let nz = vx * uy - vy * ux;
        let len = Math.hypot(nx, ny, nz);
        if (len < 1e-12) {
          // The closed tip of a limb: every ring point is the same, so point along the limb.
          const s = i ? 1 : -1;
          const o = ((j + (seg >> 1)) % seg) * 3;
          nx = s * (vx + P[up + o] - P[down + o]);
          ny = s * (vy + P[up + o + 1] - P[down + o + 1]);
          nz = s * (vz + P[up + o + 2] - P[down + o + 2]);
          len = Math.hypot(nx, ny, nz) || 1;
        }
        N[row + q] = nx / len;
        N[row + q + 1] = ny / len;
        N[row + q + 2] = nz / len;
      }
    }
  }
}
const C = new Vector3();
const X = new Vector3();
const Z = new Vector3();
