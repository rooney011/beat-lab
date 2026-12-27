/**
 * Band mode's printed set: a paper starburst knocked out of register, a halftone floor, and the comic
 * panels it is re-cut into. The players themselves are 3D (render/crew3d).
 */
import { INK, PAPER, type Dim } from '../../config/dims';
import type { DrawContext } from '../context';
import type { Rect } from '../crew3d/crew3d';
import type { CastId } from '../crew3d/lineup';

type Point = [number, number];

/** The two inks that print the set: never paper, which is the starburst itself. */
export function setInks(D: Dim): [string, string] {
  const inks = D.plates.filter((p) => p.toUpperCase() !== PAPER.toUpperCase());
  return [inks[0] ?? D.accent, inks[1] ?? D.ray];
}

/** Starburst outline, radius 1, with uneven points. */
function burst(points: number, inner: number, seed: number): Path2D {
  const p = new Path2D();
  for (let i = 0; i < points * 2; i++) {
    const a = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
    const r = i % 2 ? inner : 0.8 + (((i * 37 + seed * 53) % 11) / 10) * 0.2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i) p.lineTo(x, y);
    else p.moveTo(x, y);
  }
  p.closePath();
  return p;
}
const STAGE_BURST = burst(17, 0.55, 1);
const PANEL_BURST = burst(15, 0.68, 4);

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  const x = c.getContext('2d');
  if (!x) throw new Error('Canvas 2D is not available');
  return [c, x];
}

interface PanelSpec {
  poly: Point[];
  /** Which player is in the panel; 'solo' is whoever dances, or the singer in a full band. */
  who: CastId | 'solo';
  back: 'burst' | 'tone';
}
/** Panels as fractions of the stage, with paper gutters between them. */
// prettier-ignore
const DESK: PanelSpec[][] = [
  [
    { poly: [[0.015, 0.024], [0.606, 0.024], [0.535, 0.556], [0.015, 0.609]], who: 'boon', back: 'tone' },
    { poly: [[0.621, 0.024], [0.985, 0.024], [0.985, 0.518], [0.551, 0.553]], who: 'kiko', back: 'burst' },
    { poly: [[0.015, 0.633], [0.444, 0.589], [0.497, 0.976], [0.015, 0.976]], who: 'solo', back: 'burst' },
    { poly: [[0.46, 0.587], [0.985, 0.542], [0.985, 0.976], [0.513, 0.976]], who: 'tape', back: 'tone' },
  ],
  [
    { poly: [[0.015, 0.024], [0.36, 0.024], [0.29, 0.976], [0.015, 0.976]], who: 'sol', back: 'burst' },
    { poly: [[0.375, 0.024], [0.985, 0.024], [0.985, 0.47], [0.34, 0.53]], who: 'boon', back: 'tone' },
    { poly: [[0.338, 0.556], [0.985, 0.496], [0.985, 0.976], [0.305, 0.976]], who: 'kiko', back: 'burst' },
  ],
  [
    { poly: [[0.015, 0.024], [0.48, 0.024], [0.56, 0.976], [0.015, 0.976]], who: 'boon', back: 'burst' },
    { poly: [[0.495, 0.024], [0.985, 0.024], [0.985, 0.976], [0.575, 0.976]], who: 'sol', back: 'tone' },
  ],
];
// prettier-ignore
const PHONE: PanelSpec[][] = [
  [
    { poly: [[0.03, 0.015], [0.97, 0.015], [0.97, 0.36], [0.03, 0.4]], who: 'boon', back: 'tone' },
    { poly: [[0.03, 0.418], [0.97, 0.378], [0.97, 0.7], [0.03, 0.66]], who: 'sol', back: 'burst' },
    { poly: [[0.03, 0.678], [0.97, 0.718], [0.97, 0.985], [0.03, 0.985]], who: 'kiko', back: 'tone' },
  ],
  [
    { poly: [[0.03, 0.015], [0.97, 0.015], [0.97, 0.52], [0.03, 0.46]], who: 'kiko', back: 'burst' },
    { poly: [[0.03, 0.478], [0.97, 0.538], [0.97, 0.985], [0.03, 0.985]], who: 'boon', back: 'tone' },
  ],
];

/** Phones with the player card up have half the height, so the first player gets most of it. */
// prettier-ignore
const PHONE_SHORT: PanelSpec[][] = [
  [
    { poly: [[0.03, 0.02], [0.97, 0.02], [0.97, 0.57], [0.03, 0.63]], who: 'boon', back: 'tone' },
    { poly: [[0.03, 0.66], [0.97, 0.6], [0.97, 0.98], [0.03, 0.98]], who: 'kiko', back: 'burst' },
  ],
  [
    { poly: [[0.03, 0.02], [0.97, 0.02], [0.97, 0.63], [0.03, 0.57]], who: 'sol', back: 'burst' },
    { poly: [[0.03, 0.6], [0.97, 0.66], [0.97, 0.98], [0.03, 0.98]], who: 'tape', back: 'tone' },
  ],
];

export const bandCuts = (phone: boolean): number => (phone ? PHONE : DESK).length;

export class Bandstand {
  private readonly cache = new Map<string, HTMLCanvasElement>();

  /** Keep a few finished prints: one set per look and size, dropped when either changes for good. */
  private print(key: string, w: number, h: number, paint: (x: CanvasRenderingContext2D) => void): HTMLCanvasElement {
    let c = this.cache.get(key);
    if (!c) {
      if (this.cache.size > 24) this.cache.clear();
      const [cv, x] = canvas(w, h);
      paint(x);
      this.cache.set(key, cv);
      c = cv;
    }
    return c;
  }

  /** Halftone rows whose dots grow toward the bottom edge. */
  private tone(color: string, w: number, h: number, k: number): HTMLCanvasElement {
    return this.print(`tone|${color}|${Math.round(w)}|${Math.round(h)}`, w, h, (x) => {
      const pitch = 14 * k;
      const row = pitch * 0.72;
      x.fillStyle = color;
      x.beginPath();
      for (let j = 0; j * row < h + pitch; j++) {
        const r = Math.pow((j * row) / h, 0.8) * pitch * 0.44;
        for (let i = -1; i * pitch < w + pitch; i++) {
          const px = (i + (j % 2) / 2) * pitch;
          x.moveTo(px + r, j * row);
          x.arc(px, j * row, r, 0, Math.PI * 2);
        }
      }
      x.fill();
    });
  }

  /** A burst with an ink key line and halftone creeping in from its points. Radius r, centred. */
  private sun(shape: Path2D, id: string, paper: string, dots: string, r: number, k: number): HTMLCanvasElement {
    const size = r * 2 + 12 * k;
    return this.print(`sun|${id}|${paper}|${dots}|${Math.round(r)}`, size, size, (x) => {
      x.translate(size / 2, size / 2);
      x.save();
      x.scale(r, r);
      x.fillStyle = paper;
      x.fill(shape);
      x.clip(shape);
      x.scale(1 / r, 1 / r);
      const pitch = 13 * k;
      x.fillStyle = dots;
      x.globalAlpha = 0.6;
      x.beginPath();
      const n = Math.ceil(r / (pitch * 0.86));
      for (let j = -n; j <= n; j++)
        for (let i = -n; i <= n; i++) {
          const px = (i + (j & 1) / 2) * pitch;
          const py = j * pitch * 0.86;
          const d = Math.hypot(px, py) / r;
          if (d < 0.4) continue;
          const dot = Math.min(1, (d - 0.4) / 0.35) * pitch * 0.34;
          x.moveTo(px + dot, py);
          x.arc(px, py, dot, 0, Math.PI * 2);
        }
      x.fill();
      x.restore();
      x.scale(r, r);
      x.lineWidth = (5 * k) / r;
      x.lineJoin = 'miter';
      x.strokeStyle = INK;
      x.stroke(shape);
    });
  }

  /** The set behind the band. `floor` is where the players' feet are, in pixels from the top. */
  draw(dc: DrawContext, floor: number): void {
    const { c, W, H, k, D, off, f, calm, mob, t } = dc;
    const [a, b] = setInks(D);
    const r = Math.min(H * 0.66, W * (mob ? 0.78 : 0.42)) * (1 + (calm ? 0.004 : 0.03) * f.pulse);
    const base = Math.round(Math.min(H * 0.66, W * (mob ? 0.78 : 0.42)));
    const cx = W / 2;
    const cy = Math.min(H * 0.47, floor * 0.56);
    c.save();
    c.translate(cx, cy);
    if (!calm) c.rotate(Math.sin(t * 0.0002) * 0.05);
    for (const [ink, dx, dy] of [
      [b, -1, 0.7],
      [a, 1, -0.6],
    ] as const) {
      c.save();
      c.translate((dx * 8 * k + dx * off) | 0, (dy * 6 * k + dy * off * 0.6) | 0);
      c.scale(r * 1.02, r * 1.02);
      c.fillStyle = ink;
      c.fill(STAGE_BURST);
      c.restore();
    }
    const sun = this.sun(STAGE_BURST, 'stage', PAPER, a, base, k);
    const z = r / base;
    c.drawImage(sun, (-sun.width / 2) * z, (-sun.height / 2) * z, sun.width * z, sun.height * z);
    c.restore();
    const top = floor * 0.7;
    // A shade under the dots, so the feet read against the starburst.
    const g = c.createLinearGradient(0, top, 0, H);
    g.addColorStop(0, 'rgba(11,10,16,0)');
    g.addColorStop(0.55, 'rgba(11,10,16,0.72)');
    g.addColorStop(1, 'rgba(11,10,16,0.9)');
    c.fillStyle = g;
    c.fillRect(-W * 0.05, top, W * 1.1, H * 1.05 - top);
    c.drawImage(this.tone(b, W * 1.1, H * 1.05 - top, k), -W * 0.05, top);
  }

  /** Cut the stage into comic panels, one player in each. */
  panels(
    c: CanvasRenderingContext2D,
    o: {
      W: number;
      H: number;
      /** Panels fill the stage down to here; below is the player bar. */
      floor: number;
      /** Buttons cover the stage down to here; heads stay below. */
      clear: number;
      k: number;
      D: Dim;
      phone: boolean;
      index: number;
      solo: CastId;
      zoom: number;
      /** Leave room for the lyric strips over the top panels. */
      lyrics: boolean;
    },
    closeUp: (who: CastId, to: Rect, headroom: number) => void,
  ): void {
    const { W, H, k, D } = o;
    const set = (!o.phone ? DESK : o.floor < H * 0.8 ? PHONE_SHORT : PHONE)[o.index];
    const [a, b] = setInks(D);
    const yellow = D.caption.toUpperCase() === PAPER.toUpperCase() ? '#FFE23B' : D.caption;
    const grounds: [string, string][] = [
      [yellow, a],
      [b, a],
      [a, b],
      [D.accent, INK],
    ];
    c.fillStyle = PAPER;
    c.fillRect(0, 0, W, H);
    // When the bar is up, the bottom gutter grows a little to clear its shadow.
    const tall = o.floor < H ? o.floor - 6 * k : H;
    set.forEach((p, i) => {
      const xs = p.poly.map((q) => q[0] * W);
      const ys = p.poly.map((q) => q[1] * tall);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      const w = Math.max(...xs) - x;
      const h = Math.max(...ys) - y;
      const [ground, dots] = grounds[i % grounds.length];
      const path = new Path2D();
      p.poly.forEach((q, j) => (j ? path.lineTo(q[0] * W, q[1] * tall) : path.moveTo(q[0] * W, q[1] * tall)));
      path.closePath();
      c.save();
      c.clip(path);
      c.fillStyle = ground;
      c.fillRect(x, y, w, h);
      const z = o.zoom;
      c.translate(x + w / 2, y + h / 2);
      c.scale(z, z);
      if (p.back === 'burst') {
        const r = Math.max(w, h) * 0.62;
        const sun = this.sun(PANEL_BURST, 'panel', PAPER, dots, r, k);
        c.drawImage(sun, -sun.width / 2, -sun.height / 2);
      } else c.drawImage(this.tone(dots === ground ? INK : dots, w, h * 0.6, k), -w / 2, -h * 0.1);
      c.translate(-x - w / 2, -y - h / 2);
      const words = o.lyrics && y < tall * 0.1 ? (o.phone ? 0.38 : 0.2) : 0;
      const hidden = Math.max(0, Math.min(0.35, (o.clear - y) / h));
      closeUp(p.who === 'solo' ? o.solo : p.who, { x, y, w, h }, Math.max(words, hidden / (1 - hidden)));
      c.restore();
      c.lineWidth = 6 * k;
      c.lineJoin = 'miter';
      c.strokeStyle = INK;
      c.stroke(path);
    });
  }
}
