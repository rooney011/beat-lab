/**
 * The 3D ink crew. One WebGL canvas, one set of six figures and one simulation step per frame; the live
 * stage and the clip stage each ask for their own picture, which is copied into their 2D canvas.
 */
import {
  CircleGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  LinearToneMapping,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  ShadowMaterial,
  WebGLRenderer,
  type Camera,
} from 'three';
import type { Lineup, MoodId } from '../../types';
import { INSTRUMENTS, PLAYER_MOVE } from './band';
import { CAST } from './cast';
import { Figure } from './figure';
import { CAST_IDS, LINES, dancerOrder, dancerSlots, type CastId } from './lineup';
import { CH, MOVES, REST_POSE, moveAt, sample, starAt, type DancerRole, type Pose } from './moves';

export interface CrewFrame {
  t: number;
  dt: number;
  /** Beat clock and its tempo. */
  ph: number;
  bpm: number;
  mood: MoodId | null;
  playing: boolean;
  calm: boolean;
  /** Kick envelope and mid level, 0..1. */
  pulse: number;
  mids: number;
  songKey: string;
  /** Mini dancers on the sound line (how many), or the band. */
  scene: { dancers: number } | { band: Lineup };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Figure heights in metres that fill one dancer slot, and how far the band spreads. */
const DANCER_M = 2.05;
const DRUM_RISER = 0.31;
const N = CAST.length;

const idle = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/** Half-blended toward standing still. */
const soften = (v: Pose, amount: number): Pose => v.map((x, i) => REST_POSE[i] + (x - REST_POSE[i]) * amount);

export class Crew3D {
  /** The graphics context was taken away (driver reset, too many tabs). three.js restores it itself. */
  lost = false;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly figs: Figure[] = [];
  private readonly key = new DirectionalLight('#fff3e0', 2.5);
  private readonly floor: Mesh;
  private readonly wide = new OrthographicCamera(-1, 1, 1, -1, 0.1, 60);
  private readonly lens = new PerspectiveCamera(26, 2, 0.1, 60);
  private lastT = -1;
  private started = false;
  private order: { key: string; list: number[] } = { key: '', list: CAST_IDS.map((_, i) => i) };
  /** Per figure: how far it has joined (0..1), and how far it has walked to the solo spot. */
  private readonly joined = new Float32Array(N);
  private readonly solo = new Float32Array(N);
  private steps = 0;
  private lineup: Lineup | null = null;

  private constructor(canvas: HTMLCanvasElement, context: WebGL2RenderingContext) {
    const R = new WebGLRenderer({ canvas, context, antialias: true, alpha: true });
    this.renderer = R;
    R.setPixelRatio(1);
    R.setClearColor(0x000000, 0);
    R.setScissorTest(true);
    R.shadowMap.enabled = true;
    R.shadowMap.type = PCFShadowMap;
    R.toneMapping = LinearToneMapping;
    R.toneMappingExposure = 0.72;
    canvas.addEventListener('webglcontextlost', () => (this.lost = true));
    canvas.addEventListener('webglcontextrestored', () => {
      this.studio();
      this.lost = false;
    });

    const { key } = this;
    key.position.set(5.2, 12, 10);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 5;
    const rimA = new DirectionalLight('#ff4fa3', 2);
    const rimB = new DirectionalLight('#4f86ff', 2.2);
    rimA.position.set(-5, 3, -4);
    rimB.position.set(5, 3, -4);
    this.floor = new Mesh(new CircleGeometry(30, 48), new ShadowMaterial({ opacity: 0.5 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.scene.add(key, rimA, rimB, this.floor);
    this.studio();
  }

  /** Build the crew a piece at a time, so the visuals keep running while it loads. */
  static async create(canvas: HTMLCanvasElement, context: WebGL2RenderingContext): Promise<Crew3D> {
    const crew = new Crew3D(canvas, context);
    for (const S of CAST) {
      await idle();
      const f = new Figure(S);
      await idle();
      f.equip(INSTRUMENTS[S.plays]());
      f.apply(0);
      crew.figs.push(f);
      crew.scene.add(f.root);
    }
    await idle();
    await crew.renderer.compileAsync(crew.scene, crew.lens);
    return crew;
  }

  /** Soft boxes around the figures, baked into one reflection map. */
  private studio(): void {
    const room = new Scene();
    room.background = new Color('#2a2430');
    const panel = (color: string, power: number, w: number, h: number, x: number, y: number, z: number): void => {
      const m = new Mesh(
        new PlaneGeometry(w, h),
        new MeshBasicMaterial({ color: new Color(color).multiplyScalar(power), side: DoubleSide }),
      );
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      room.add(m);
    };
    panel('#fff4e2', 9, 5, 5, 3, 6, 4);
    panel('#ff7fb8', 5, 3, 7, -7, 2, 0);
    panel('#7fa2ff', 5, 3, 7, 7, 2, -2);
    panel('#ffffff', 2, 8, 2, 0, 1, 8);
    const gen = new PMREMGenerator(this.renderer);
    this.scene.environment = gen.fromScene(room, 0.03).texture;
    gen.dispose();
  }

  // ---------------------------------------------------------------- simulation

  /** Cast indexes of the mini dancers in joining order. */
  private cast(songKey: string): number[] {
    if (this.order.key !== songKey) this.order = { key: songKey, list: dancerOrder(songKey) };
    return this.order.list;
  }

  /** Move everyone on by one frame. Calling it again with the same time does nothing. */
  step(fr: CrewFrame): void {
    if (fr.t === this.lastT) return;
    this.lastT = fr.t;
    const line = 'band' in fr.scene ? LINES[fr.scene.band] : null;
    const count = 'dancers' in fr.scene ? fr.scene.dancers : 0;
    const lineup = 'band' in fr.scene ? fr.scene.band : null;
    const order = this.cast(fr.songKey);
    // Switching scene is a cut, not a walk: everyone starts in place.
    const cut = !this.started || lineup !== this.lineup;
    this.started = true;
    this.lineup = lineup;
    if (fr.playing) this.steps = fr.ph * 4;
    const mood = fr.mood ?? 'none';
    const stars = line ? line.stars.map((id) => CAST_IDS.indexOf(id)) : order.slice(0, count);
    const star = fr.playing && !fr.calm ? starAt(fr.ph + 0.8, { mood, stars }) : -1;
    this.figs.forEach((f, i) => {
      const slot = order.indexOf(i);
      const here = line ? true : slot < count;
      const plays = !!line && line.play.includes(CAST[i].id as CastId);
      if (plays !== f.playing) f.setPlaying(plays);
      const goal = here ? 1 : 0;
      const rate = fr.dt / 0.22;
      this.joined[i] = cut && line ? 1 : Math.max(0, Math.min(1, this.joined[i] + (goal ? rate : -rate)));
      const front = line && star === i ? 1 : 0;
      this.solo[i] = cut ? front : this.solo[i] + (front - this.solo[i]) * (1 - Math.exp(-fr.dt * 7));
      if (!this.joined[i]) return;
      const role: DancerRole = { mood, me: i, slot, sig: CAST[i].sig, solo: CAST[i].solo, stars };
      const [pose, stiff] = this.target(fr, i, plays, role);
      if (f.play) {
        const { song } = f.play;
        song.s = this.steps;
        song.mood = fr.mood ?? 'dreamy';
        song.pulse = fr.playing ? fr.pulse : 0;
        song.voice = fr.playing ? Math.min(1, 0.35 + fr.mids * 1.4) : 0;
        if (plays && f.play.pedal !== undefined) pose[CH.FOOT_R_HEEL] = 0.45 * f.play.pedal;
      }
      if (cut) f.snap(pose);
      else f.chase(pose, fr.dt, stiff);
      f.apply(fr.t / 1000, i * 0.61);
    });
  }

  /** The pose a figure is heading for, and how hard it snaps to it. */
  private target(fr: CrewFrame, i: number, plays: boolean, role: DancerRole): [Pose, number] {
    const own = PLAYER_MOVE[CAST[i].plays];
    if (fr.playing && !fr.calm) {
      const [v, m] = sample(fr.ph, fr.bpm, plays ? (p) => [own, p] : (p) => moveAt(p, role));
      return [v, m.stiff];
    }
    // Calm mode keeps time at half speed with small moves; a paused song leaves an idle sway.
    const [v] = sample(fr.ph / 2, fr.bpm / 2, (p) => [plays ? own : 'twostep', p]);
    if (!plays) return [soften(v, fr.playing ? 0.5 : 0.3), 14];
    const still = MOVES[own].at(0);
    return [v.map((x, j) => still[j] + (x - still[j]) * (fr.playing ? 0.5 : 0.15)), 14];
  }

  // ---------------------------------------------------------------- pictures

  /** Draw the scene into the shared canvas and copy it to `c`. The canvas only ever grows. */
  private shoot(c: CanvasRenderingContext2D, cam: Camera, to: Rect, spread: number): void {
    const w = Math.max(2, Math.round(to.w));
    const h = Math.max(2, Math.round(to.h));
    const R = this.renderer;
    const cv = R.domElement;
    if (cv.width < w || cv.height < h) R.setSize(Math.max(cv.width, w), Math.max(cv.height, h), false);
    const box = this.key.shadow.camera;
    if (box.right !== spread) {
      box.left = -spread;
      box.right = spread;
      box.top = Math.min(spread, 5);
      box.bottom = -box.top;
      box.near = 4;
      box.far = 30;
      box.updateProjectionMatrix();
    }
    R.setViewport(0, 0, w, h);
    R.setScissor(0, 0, w, h);
    R.render(this.scene, cam);
    c.drawImage(cv, 0, cv.height - h, w, h, to.x, to.y, to.w, to.h);
  }

  /**
   * The mini dancers, standing on the sound line. `ground(x)` is the line's height in pixels at x
   * (0..1). Fills `to` with a transparent picture; returns false if nobody is on stage.
   */
  dancers(c: CanvasRenderingContext2D, to: Rect, size: number, phone: boolean, ground: (x: number) => number): boolean {
    const slots = dancerSlots(phone);
    const ppm = size / DANCER_M;
    const midY = to.y + to.h / 2;
    let any = false;
    this.floor.visible = false;
    this.figs.forEach((f, i) => {
      const slot = this.order.list.indexOf(i);
      const on = slot < slots.length && this.joined[i] > 0;
      f.root.visible = on;
      if (!on) return;
      any = true;
      const x = slots[slot];
      f.root.position.set((x - 0.5) * (to.w / ppm), (midY - ground(x)) / ppm, 0);
      // Everyone angles in a little toward the middle of the stage.
      f.root.rotation.y = (0.5 - x) * 0.7;
      const s = this.joined[i];
      f.root.scale.setScalar(Math.max(0.001, 1 + 2.7 * Math.pow(s - 1, 3) + 1.7 * Math.pow(s - 1, 2)));
    });
    if (!any) return false;
    const cam = this.wide;
    cam.left = -to.w / ppm / 2;
    cam.right = -cam.left;
    cam.top = to.h / ppm / 2;
    cam.bottom = -cam.top;
    cam.position.set(0, 3.2, 20);
    cam.lookAt(0, 0, 0);
    cam.updateProjectionMatrix();
    this.shoot(c, cam, to, Math.max(4, to.w / ppm / 2 + 1));
    return true;
  }

  /** The whole band on its floor, filling `to`. */
  band(c: CanvasRenderingContext2D, to: Rect): void {
    const line = LINES[this.lineup ?? 'mix'];
    const narrow = to.w < to.h * 1.15;
    this.floor.visible = true;
    this.figs.forEach((f, i) => {
      const id = CAST[i].id as CastId;
      const [x, z, turn] = line.at[id];
      const u = this.solo[i];
      const X = x * (narrow ? 0.55 : 1);
      const Z = z * (narrow ? 1.7 : 1);
      f.root.visible = true;
      f.root.scale.setScalar(1);
      f.root.position.set(
        X + (line.front[0] * (narrow ? 0.5 : 1) - X) * u,
        f.playing && CAST[i].plays === 'drums' ? DRUM_RISER : 0,
        Z + (line.front[1] + (narrow ? 0.5 : 0) - Z) * u,
      );
      f.root.rotation.y = turn * (1 - u);
    });
    const cam = this.lens;
    const aspect = to.w / to.h;
    cam.fov = 26;
    cam.aspect = aspect;
    const half = Math.tan((cam.fov * Math.PI) / 360);
    // Wide enough for the end dancers' outstretched arms.
    const width = narrow ? 4.75 : 8.35;
    const d = Math.max(3 / (2 * half), width / (2 * half * aspect)) + 0.6;
    // Feet near the bottom of the picture, whatever its shape.
    const seen = 2 * half * d;
    const y = seen / 2 - (narrow ? 0.78 : 0.68);
    cam.position.set(0, y + 0.62, d);
    cam.lookAt(0, y, 0);
    cam.updateProjectionMatrix();
    this.shoot(c, cam, to, 4.6);
  }

  /** One figure in close-up, for a comic panel. `headroom` leaves that share of the panel free on top. */
  closeUp(c: CanvasRenderingContext2D, id: CastId, to: Rect, headroom: number): void {
    const i = CAST_IDS.indexOf(id);
    const S = CAST[i];
    const plays = this.figs[i].playing;
    this.floor.visible = !plays;
    this.figs.forEach((f, j) => (f.root.visible = i === j));
    const f = this.figs[i];
    const drums = plays && S.plays === 'drums';
    f.root.scale.setScalar(1);
    f.root.position.set(0, drums ? DRUM_RISER : 0, 0);
    f.root.rotation.y = LINES[this.lineup ?? 'mix'].at[id][2] * 0.8;
    const cam = this.lens;
    cam.fov = 20;
    cam.aspect = to.w / to.h;
    // Players from the waist up, dancers head to toe.
    const tall = S.L + S.T;
    const body = drums ? 1.95 : plays ? 1.5 : tall + 1;
    const high = body * (1 + headroom);
    const wide = drums ? 2 : plays ? 1.5 : 1.9;
    const mid = (drums ? tall * 0.5 + 0.72 : plays ? tall + 0.02 : body * 0.45) + (body * headroom) / 2;
    const half = Math.tan((cam.fov * Math.PI) / 360);
    const d = Math.max(high / (2 * half), wide / (2 * half * cam.aspect));
    cam.position.set(0, mid + 0.55, d);
    cam.lookAt(0, mid, 0);
    cam.updateProjectionMatrix();
    this.shoot(c, cam, to, 2.6);
  }

  /** Who is playing right now, for the panel cuts. */
  get players(): readonly CastId[] {
    return this.lineup ? LINES[this.lineup].play : [];
  }
}
