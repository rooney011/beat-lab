import type { Dim, Panel } from '../config/dims';
import { DIMS, INK, LAYERS, PANEL_LAYOUTS, PAPER, CREW_COUNT } from '../config/dims';
import type { SongProfile } from '../analysis/mood';
import type { Analysis, AppState, Features, MoodId, Quality } from '../types';
import { easeInOutCubic, slam } from '../util/math';
import type { DrawContext } from './context';
import { crew3d } from './crew3d/host';
import { LINES } from './crew3d/lineup';
import { Bandstand, bandCuts } from './layers/bandstand';
import { Burst } from './layers/burst';
import { Crew } from './layers/crew';
import { Hits, type StageBox } from './layers/hits';
import { Rings } from './layers/rings';
import { drawString } from './layers/string';
import { drawTowers } from './layers/towers';
import { GiantWord } from './layers/word';
import { Patterns, makeTextures } from './patterns';
import { FlashBudget, LuminanceClamp } from './safety';
import { LookTracker, SceneDirector, tintDim } from './scenes';

export interface StageFrame {
  a: Analysis;
  t: number;
  dt: number;
  s: AppState;
  /** Dimension currently on stage. */
  dim: number;
  profile: SongProfile | null;
  motion: number;
  /** Giant background word. */
  word: string;
  /** Advances the dimension wipe; returns progress and target, or null. */
  wipe: (durationMs: number) => { p: number; to: number } | null;
  /** Draws lyrics on the composited frame (after panel cuts, so captions never get cut up). */
  drawLyrics: (c: CanvasRenderingContext2D, D: Dim, k: number, kick: number) => void;
  /** Envelope for the string's jitter (first standing-wave mode). */
  envelope: Float32Array;
  /** Share of the stage height covered by the player bar, so the band stands above it. */
  inset: number;
  /** Share of the stage height covered by the buttons along the top, so close-ups keep faces below them. */
  top: number;
}

type Eased = { bg: number; word: number; towers: number };

/**
 * The stage renderer. Layers are drawn into an off-screen scene canvas under a "camera"
 * (beat shake, slow roll, pulse zoom), then composited to the visible canvas: whole, slam-zoomed,
 * or re-cut into comic panels. Static Bloom adds scanlines (and torn scenery, if switched on).
 * Sound words, lyrics, dimension wipes and the photosensitivity guards go on top, so a panel cut
 * never crops a word.
 */
export class Stage {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly scene = document.createElement('canvas');
  private readonly sx: CanvasRenderingContext2D;
  private readonly temp = document.createElement('canvas');
  private readonly tx: CanvasRenderingContext2D;
  private readonly pat: Patterns;
  private readonly grain: CanvasPattern | null;
  private readonly scan: CanvasPattern | null;
  private readonly jit = new Float32Array(40);
  private frameNo = 0;
  /** Device-pixel scale. */
  k = 1;

  /** Plate kick (0..1), decays over 160 ms. */
  kick = 0;
  /** Scripted build tension (0..1): grows the camera push-in and plate misregistration. */
  tension = 0;
  private camKick = 0;
  private camDir = 0;
  private panels: Panel[] | null = null;
  /** Band mode: which set of close-ups is up, or -1 for the whole band. */
  private bandCut = -1;
  private inset = -1;
  private layoutIdx = -1;
  private lastCut = -9999;
  private cutT = -9999;
  private cutFlash = false;
  private invertOK = false;
  private tearFrames = 0;
  private readonly eased: Eased = { bg: 1, word: 1, towers: 1 };
  private readonly swapCache = new Map<string, Dim>();
  /** Per (dimension, swap, cover palette) tinted dimension, so nothing is allocated per frame. */
  private readonly tintCache = new Map<string, Dim>();
  private sceneAttr = '';
  private castAttr = '';
  /** Time of the last beat the viewer saw (drives the strip LED). */
  lastBeatSeen = -9999;

  /** Keeps the song's look current (mood energy/brightness, tempo, cover palette). */
  readonly tracker = new LookTracker();
  /** Picks and draws the background scene for the song's mood and dimension. */
  readonly director = new SceneDirector(this.tracker.look);
  readonly word = new GiantWord();
  readonly rings = new Rings();
  readonly burst = new Burst();
  readonly crew = new Crew();
  private readonly bandstand = new Bandstand();
  readonly hits = new Hits();
  readonly flashes = new FlashBudget();
  readonly clamp = new LuminanceClamp();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    const sx = this.scene.getContext('2d');
    const tx = this.temp.getContext('2d');
    if (!ctx || !sx || !tx) throw new Error('Canvas 2D is not available');
    this.ctx = ctx;
    this.sx = sx;
    this.tx = tx;
    this.pat = new Patterns(sx);
    const tex = makeTextures(sx);
    this.grain = tex.grain;
    this.scan = tex.scan;
    for (let i = 0; i < this.jit.length; i++) this.jit[i] = Math.random() * 2 - 1;
  }

  /** Size the canvases for a CSS box. Render scale is capped at 1.5× device pixels, times quality. */
  resize(cssW: number, cssH: number, qualityScale: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * qualityScale;
    const W = Math.max(4, Math.round(cssW * dpr));
    const H = Math.max(4, Math.round(cssH * dpr));
    if (this.canvas.width !== W || this.canvas.height !== H || this.scene.width !== W || this.scene.height !== H) {
      for (const c of [this.canvas, this.scene, this.temp]) {
        c.width = W;
        c.height = H;
      }
    }
    this.k = dpr;
  }

  /** The visible canvas's context, to tell the live stage from a clip stage in shared callbacks. */
  get context(): CanvasRenderingContext2D {
    return this.ctx;
  }

  static qualityScale(q: Quality, auto: number): number {
    return q === 'high' ? 1 : q === 'low' ? 0.6 : auto;
  }

  /**
   * Size the stage to exact pixels (no devicePixelRatio multiply) for an offscreen clip render. The
   * stroke scale `k` is set phone-like for the clip's width so the portrait composition reads right.
   */
  setExactSize(w: number, h: number): void {
    for (const c of [this.canvas, this.scene, this.temp]) {
      c.width = w;
      c.height = h;
    }
    this.k = w / 360;
  }

  /** Adopt another stage's look + current scene, so a clip stage matches the live one from frame one. */
  syncLook(other: Stage): void {
    this.tracker.copyFrom(other.tracker);
    this.director.copyFrom(other.director, performance.now(), this.tracker.look);
  }

  private box(s: AppState): StageBox {
    return { W: this.canvas.width, H: this.canvas.height, mob: s.layout === 'mobile' };
  }

  /** React to this frame's onsets: spawn rings, stamps, splats, cuts and sound words. */
  events(f: Features, t: number, s: AppState, dim: number): void {
    if (!s.playing || s.screen !== 'live') return;
    const tr = Math.pow(s.dose / 100, 1.4) * 1.25;
    const calm = s.reduce;
    const LY = LAYERS[dim];
    const box = this.box(s);
    if (f.beat) {
      this.lastBeatSeen = t;
      if (s.fx.plates) this.kick = 1;
      if (!calm) {
        this.camKick = f.strong ? 1 : 0.55;
        this.camDir = Math.random() * Math.PI * 2;
        if (LY.rings) this.rings.spawn(t, f.strong);
        if (LY.fx && s.fx.stamps && tr > 0.15 && (f.strong || (f.intensity > 0.6 && Math.random() < 0.35)))
          this.hits.spawnStamp(t, box);
      }
    }
    if (f.snare && !calm && LY.fx && s.fx.stamps && tr > 0.1) {
      this.hits.spawnSplat(t, box);
      this.hits.spawnStreak(t, box);
    }
    if (s.stageMode === 'band') {
      this.panels = null;
      if (this.bandCut >= 0 && f.beat && t - this.lastCut > 1700) this.bandCut = -1;
      else if (f.strong && s.fx.cuts && !calm && t - this.lastCut >= 5000 && Math.random() < 0.2 + 0.4 * tr)
        this.cutBand(t, s);
      if (this.bandCut >= 0 && t - this.lastCut > 4000) this.bandCut = -1;
    } else {
      if (f.strong && s.fx.cuts && !calm && dim >= 2 && t - this.lastCut >= 450 && Math.random() < 0.25 + 0.48 * tr)
        this.cut(t, s.strict);
      if (this.panels && t - this.lastCut > 4000) this.panels = null;
    }
    if (f.strong && s.fx.letters && !calm && LY.letters && t - this.hits.lastLetter > 1200 && tr > 0.3)
      this.hits.spawnLetter(t, box);
  }

  /** Re-cut the stage into a random panel layout (or back to one frame). Costs one flash. */
  private cut(t: number, strict: boolean): void {
    const i = Math.floor(Math.random() * (PANEL_LAYOUTS.length + 1));
    if (i >= PANEL_LAYOUTS.length || i === this.layoutIdx) {
      this.panels = null;
      this.layoutIdx = -1;
    } else {
      this.layoutIdx = i;
      this.panels = PANEL_LAYOUTS[i];
    }
    this.cutT = t;
    this.lastCut = t;
    this.cutFlash = this.flashes.take(t, strict);
    this.invertOK = this.cutFlash;
  }

  /**
   * Cut the band into close-ups. The bright paper gutters lift the whole frame's brightness, so this
   * needs a flash from the budget and never comes more than once in five seconds.
   */
  private cutBand(t: number, s: AppState): void {
    if (!this.flashes.take(t, s.strict)) return;
    this.bandCut = Math.floor(Math.random() * bandCuts(s.layout === 'mobile'));
    this.cutT = t;
    this.lastCut = t;
  }

  /**
   * The scripted drop landing (docs/ROADMAP.md §2.3): a hard impact on Static Bloom, with a plate + camera
   * kick and a spark burst, with a budgeted white flash. Calm mode cuts without the flash. The hard
   * dimension jump itself is the caller's (App → DimensionDirector.reset), so there's no wipe.
   */
  dropCut(t: number, strict: boolean, calm: boolean): void {
    this.kick = 1;
    this.camKick = 1;
    this.camDir = Math.random() * Math.PI * 2;
    this.hits.sparkBurstPending = true;
    this.cutT = t;
    this.lastCut = t;
    this.cutFlash = !calm && this.flashes.take(t, strict);
    this.invertOK = this.cutFlash;
    // In Band mode the drop is where the close-ups belong.
    if (this.cutFlash && this.inset >= 0) this.bandCut = 0;
  }

  /**
   * Static Bloom's optional tear: shift strips of the scene sideways for a few frames on a hit. It
   * runs before the figures are drawn, so it can never cut a dancer or the band apart.
   */
  private tear(f: Features, k: number, tr: number): void {
    if (this.tearFrames > 0) {
      const { width: W, height: H } = this.scene;
      const c = this.sx;
      this.tx.globalCompositeOperation = 'copy';
      this.tx.drawImage(this.scene, 0, 0);
      c.save();
      c.setTransform(1, 0, 0, 1, 0, 0);
      const n = 3 + Math.floor(Math.random() * 7);
      for (let i = 0; i < n; i++) {
        const y = Math.random() * H;
        const h = Math.max(1, Math.min((6 + Math.random() * 56) * k, H - y));
        const dx = (Math.random() * 2 - 1) * W * 0.04 * Math.max(0.3, tr);
        c.drawImage(this.temp, 0, y, W, h, dx, y, W, h);
      }
      c.restore();
      this.tearFrames--;
    } else if ((f.highs > 0.75 && Math.random() < 0.2) || f.strong) this.tearFrames = 2 + Math.floor(Math.random() * 3);
  }

  private dimFor(dim: number, profile: SongProfile | null): Dim {
    const D0 = DIMS[dim];
    if (!profile?.swap) return D0;
    let D = this.swapCache.get(D0.id);
    if (!D) {
      D = { ...D0, plates: [D0.plates[1], D0.plates[0], D0.plates[2]] };
      this.swapCache.set(D0.id, D);
    }
    return D;
  }

  /** The frame's dimension: plates swapped for this song, then tinted toward the cover palette. */
  private frameDim(dim: number, profile: SongProfile | null): Dim {
    const base = this.dimFor(dim, profile);
    const p = this.tracker.look.palette;
    if (!p) return base;
    const key = `${dim}:${profile?.swap ? 1 : 0}:${p.inks.join()}|${p.ray}|${p.stage}`;
    let D = this.tintCache.get(key);
    if (!D) {
      // Inkfall stays mostly monochrome; the colour dimensions take more of the cover's inks.
      D = tintDim(base, p, dim === 0 ? 0.35 : 0.6);
      this.tintCache.set(key, D);
    }
    return D;
  }

  render(fr: StageFrame): void {
    const cv = this.canvas;
    const ctx = this.ctx;
    const sc = this.sx;
    if (cv.width < 4 || this.scene.width !== cv.width) return;
    const { a, t, dt, s, dim } = fr;
    const f = a.f;
    const W = cv.width;
    const H = cv.height;
    const k = this.k;
    this.tracker.update(dt);
    const D = this.frameDim(dim, fr.profile);
    const dose = s.dose / 100;
    const tr = Math.pow(dose, 1.4) * 1.25;
    const calm = s.reduce;
    const mob = s.layout === 'mobile';
    const cover = s.screen === 'cover';
    const live = s.screen === 'live';
    const band = live && s.stageMode === 'band';
    if (!band || calm) this.bandCut = -1;
    if (band) this.panels = null;
    else this.inset = -1;
    const cx = W * (cover ? (mob ? 0.5 : 0.68) : mob ? 0.5 : 0.56);
    const cy = H * (mob ? 0.36 : cover ? 0.4 : 0.44);
    const md = Math.min(W, H);
    this.kick = Math.max(0, this.kick - dt / 0.16);
    this.camKick = Math.max(0, this.camKick - dt / 0.22);
    this.frameNo = (this.frameNo + 1) % 3;
    if (this.frameNo === 0) for (let i = 0; i < this.jit.length; i++) this.jit[i] = Math.random() * 2 - 1;
    this.crew.updateClock(dt, t, f, { playing: s.playing, live, clockBpm: fr.profile?.clockBpm ?? 0, bpm: s.bpm });
    const off =
      (s.fx.plates
        ? calm
          ? Math.min(3, 1 + f.highs * 2)
          : 2 + this.kick * (4 + 6 * tr) + f.highs * 12 * tr + this.tension * 5
        : 1) *
      k *
      (D.id === 'riso' ? 1.6 : 1);
    const R = md * (mob ? 0.2 : 0.16) * (1 + f.pulse * 0.1 * (0.5 + dose));
    const dc: DrawContext = {
      c: sc,
      W,
      H,
      k,
      md,
      cx,
      cy,
      R,
      off,
      dose,
      tr,
      calm,
      mob,
      t,
      dt,
      D,
      dim,
      a,
      f,
      pat: this.pat,
      jit: this.jit,
      motion: fr.motion,
    };

    // Scene, under the camera.
    sc.setTransform(1, 0, 0, 1, 0, 0);
    sc.globalCompositeOperation = 'source-over';
    sc.globalAlpha = 1;
    sc.fillStyle = D.stage;
    sc.fillRect(0, 0, W, H);
    const ck = calm ? 0 : this.camKick * Math.max(0.4, tr);
    const shx = Math.cos(this.camDir) * ck * 10 * k;
    const shy = Math.sin(this.camDir) * ck * 10 * k;
    const camZ = 1 + ck * 0.035 + (calm ? 0 : f.pulse * 0.015 + this.tension * 0.03);
    const camR = calm ? 0 : Math.sin(t * 0.00025) * 0.015 + ck * 0.01;
    const camera = (c: CanvasRenderingContext2D): void => {
      c.save();
      c.translate(W / 2 + shx, H / 2 + shy);
      c.rotate(camR);
      c.scale(camZ, camZ);
      c.translate(-W / 2, -H / 2);
    };
    camera(sc);
    const torn = D.id === 'static' && s.fx.slices && s.playing && !calm;
    const budget = LAYERS[dim];
    const [desk, phone] = CREW_COUNT[dim];
    const dancers = s.fx.dancers && budget.crew ? (mob ? phone : desk) : 0;
    const crew = live && (band || s.fx.dancers) ? crew3d.get(band) : null;
    crew?.step({
      t,
      dt,
      ph: this.crew.ph,
      bpm: this.crew.bpm,
      mood: s.mood,
      playing: s.playing,
      calm,
      pulse: f.pulse,
      mids: f.mids,
      songKey: fr.profile?.key ?? 'idle',
      scene: band ? { band: s.lineup } : { dancers },
    });
    // What is on stage right now, for the end-to-end tests (like data-scene below).
    const cast = !live ? '' : crew ? (band ? 'band' : '3d') : s.fx.dancers && !band && crew3d.flat ? 'flat' : '';
    if (cast !== this.castAttr) this.canvas.dataset.crew = this.castAttr = cast;
    const ea = Math.min(1, dt * 3);
    this.eased.bg += (budget.bg - this.eased.bg) * ea;
    this.eased.word += (budget.word - this.eased.word) * ea;
    this.eased.towers += (budget.towers - this.eased.towers) * ea;
    if (band) {
      // Eased, so the band settles when the player bar comes and goes.
      this.inset = this.inset < 0 ? fr.inset : this.inset + (fr.inset - this.inset) * Math.min(1, dt * 6);
      const to = { x: 0, y: 0, w: W, h: Math.round(H * (1 - this.inset)) };
      this.bandstand.draw(dc, to.h * 0.93);
      if (torn) this.tear(f, k, tr);
      if (this.bandCut < 0) crew?.band(sc, to);
    } else {
      this.director.setDim(dim, t);
      // The scene gets the final background strength (per-dimension base × beat breathing × budget);
      // it doesn't compute it. Same formula the old Background used.
      const bgAlpha = [0.14, 0.22, 0.24, 0.18][dim] * (0.75 + 0.5 * f.pulse) * this.eased.bg;
      this.director.draw(
        {
          dc,
          alpha: bgAlpha,
          kick: this.kick,
          rings: this.rings.list,
          flash: () => !calm && this.flashes.take(t, s.strict),
        },
        t,
      );
      if (this.director.current !== this.sceneAttr) {
        this.sceneAttr = this.director.current;
        this.canvas.dataset.scene = this.sceneAttr;
      }
      if (this.eased.word > 0.01) this.word.draw(dc, fr.word, this.eased.word);
      if (this.eased.towers > 0.01) drawTowers(dc, this.eased.towers);
      drawString(dc, fr.envelope);
      if (!calm) this.rings.draw(dc);
      this.burst.draw(dc);
      if (s.fx.stamps && !calm) this.hits.drawImpacts(dc);
      if (torn) this.tear(f, k, tr);
      // The dancers go in front of the burst and the stamps: on a phone one stands right below it.
      if (crew) this.crew.draw3d(dc, crew);
      else if (s.fx.dancers && live && crew3d.flat)
        this.crew.draw(dc, {
          songKey: fr.profile?.key ?? 'idle',
          count: dancers,
          mood: s.mood as MoodId | null,
          playing: s.playing,
        });
      this.hits.drawSparks(dc, s.playing && live ? f.spark : 0);
    }
    sc.restore();
    // Band mode is centred and mostly paper, so its corners are shaded less.
    const vx = band ? W / 2 : cx;
    const vg = sc.createRadialGradient(vx, cy, md * (band ? 0.6 : 0.3), vx, cy, Math.hypot(W, H) * 0.62);
    vg.addColorStop(0, 'rgba(5,4,8,0)');
    vg.addColorStop(1, `rgba(5,4,8,${band ? 0.45 : 0.7})`);
    sc.fillStyle = vg;
    sc.fillRect(0, 0, W, H);
    if (s.fx.grain && this.grain) {
      sc.globalAlpha = D.id === 'riso' ? 0.2 : 0.08;
      sc.fillStyle = this.grain;
      sc.save();
      sc.translate(-Math.random() * 128, -Math.random() * 128);
      sc.fillRect(0, 0, W + 128, H + 128);
      sc.restore();
      sc.globalAlpha = 1;
    }

    // Composite: whole frame (with a slam zoom right after a cut) or comic panels.
    const since = t - this.cutT;
    const slamZ = since < 120 && !calm ? 1 + 0.06 * (1 - slam(since / 120)) : 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    const P = this.panels;
    if (band && crew && this.bandCut >= 0) {
      const line = LINES[s.lineup];
      const solo = line.stars[Math.floor(this.crew.ph / 8) % line.stars.length] ?? 'riso';
      this.bandstand.panels(
        ctx,
        {
          W,
          H,
          floor: H * (1 - this.inset),
          clear: H * fr.top,
          k,
          D,
          phone: mob,
          index: Math.min(this.bandCut, bandCuts(mob) - 1),
          solo,
          zoom: slamZ,
          lyrics: s.fx.lyrics && !!s.lyricSrc,
        },
        (who, to, headroom) => crew.closeUp(ctx, who, to, headroom),
      );
    } else if (!P) {
      if (slamZ !== 1) {
        const sw = W / slamZ;
        const sh = H / slamZ;
        ctx.drawImage(this.scene, (W - sw) / 2, (H - sh) / 2, sw, sh, 0, 0, W, H);
      } else ctx.drawImage(this.scene, 0, 0);
    } else {
      ctx.fillStyle = D.stage;
      ctx.fillRect(0, 0, W, H);
      for (const tl of P) {
        ctx.save();
        polyPath(ctx, tl.poly, W, H);
        ctx.clip();
        const bx = tl.bb[0] * W;
        const by = tl.bb[1] * H;
        const bw = Math.max(2, tl.bb[2] * W);
        const bh = Math.max(2, tl.bb[3] * H);
        const z = Math.max(1, tl.z * slamZ);
        const sw = Math.min(W, bw / z);
        const sh = Math.min(H, bh / z);
        const fx = cx + tl.ox * W;
        const fy = cy + tl.oy * H;
        const sx0 = Math.max(0, Math.min(W - sw, fx - sw / 2));
        const sy0 = Math.max(0, Math.min(H - sh, fy - sh / 2));
        ctx.drawImage(this.scene, sx0, sy0, sw, sh, bx, by, bw, bh);
        if (tl.mode === 'invert' && this.invertOK && !calm) {
          ctx.globalCompositeOperation = 'difference';
          ctx.fillStyle = PAPER;
          ctx.fillRect(bx, by, bw, bh);
          ctx.globalCompositeOperation = 'saturation';
          ctx.fillStyle = '#808080';
          ctx.fillRect(bx, by, bw, bh);
          ctx.globalCompositeOperation = 'source-over';
        } else if (tl.mode === 'duo' || tl.mode === 'invert') {
          ctx.globalCompositeOperation = 'color';
          ctx.fillStyle = D.accent;
          ctx.fillRect(bx, by, bw, bh);
          ctx.globalCompositeOperation = 'source-over';
        }
        ctx.restore();
      }
      ctx.lineWidth = 8 * k;
      ctx.lineJoin = 'miter';
      ctx.strokeStyle = PAPER;
      for (const tl of P) {
        polyPath(ctx, tl.poly, W, H);
        ctx.stroke();
      }
    }

    if (!band) {
      camera(ctx);
      this.hits.drawLetter({ ...dc, c: ctx });
      ctx.restore();
    }

    if (D.id === 'static' && this.scan) {
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = this.scan;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }

    if (s.fx.lyrics && live && s.source) fr.drawLyrics(ctx, D, k, this.kick);

    const w = fr.wipe(calm ? 400 : 640);
    if (w) {
      const p = w.p;
      if (!calm) {
        const Dn = DIMS[w.to];
        const e = easeInOutCubic(p);
        const bw = W * 0.26;
        const sl = H * 0.3;
        const x0 = -bw + e * (W + bw + sl);
        ctx.beginPath();
        ctx.moveTo(x0, 0);
        ctx.lineTo(x0 + bw, 0);
        ctx.lineTo(x0 + bw - sl, H);
        ctx.lineTo(x0 - sl, H);
        ctx.closePath();
        ctx.fillStyle = Dn.stage;
        ctx.fill();
        ctx.fillStyle = this.pat.dots(Dn.accent, 3 * k, 9 * k, 45);
        ctx.fill();
        ctx.lineWidth = 4 * k;
        ctx.strokeStyle = Dn.accent;
        ctx.stroke();
      } else {
        ctx.globalAlpha = 0.35 * Math.sin(Math.PI * p);
        ctx.fillStyle = INK;
        ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = 1;
      }
    }

    if (this.cutFlash) {
      this.cutFlash = false;
      if (!calm) {
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = PAPER;
        ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = 1;
      }
    }
    if (this.clamp.active(t)) {
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = '#4A4752';
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }
    this.clamp.measure(cv, t);
  }
}

function polyPath(c: CanvasRenderingContext2D, poly: [number, number][], W: number, H: number): void {
  c.beginPath();
  poly.forEach(([x, y], i) => (i ? c.lineTo(x * W, y * H) : c.moveTo(x * W, y * H)));
  c.closePath();
}
