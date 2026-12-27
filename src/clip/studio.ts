/**
 * Records ~15 s of Now Playing as a shareable portrait video (docs/ROADMAP.md §3.1). A second Stage
 * renders into an offscreen clip canvas, composed for portrait; the mix bus feeds a
 * MediaStreamAudioDestinationNode; the two tracks are muxed by MediaRecorder. The App drives the clip
 * render from its own frame loop (one `renderFrame` per frame) so the heavy per-frame analysis is
 * shared. Recording always uses the strict flash budget — clips get posted where anyone can watch.
 */
import { Stage, type StageFrame } from '../render/stage';
import { clipBitrate, clipFileName, isWebm, pickMimeType } from './format';

export type ClipPhase = 'countdown' | 'recording' | 'preview' | 'error';

export interface ClipState {
  phase: ClipPhase;
  /** Countdown 1→0, then recording 0→1 (fraction of the clip captured). */
  progress: number;
  webm: boolean;
}

export interface ClipResult {
  blob: Blob;
  url: string;
  type: string;
  webm: boolean;
  /** Seconds captured. */
  seconds: number;
}

export interface ClipOptions {
  size: { w: number; h: number };
  visualsOnly: boolean;
  durationSec: number;
  title: string;
  artist: string;
}

const COUNTDOWN_MS = 3000;
const RENDER_FPS = 30;

export class ClipStudio {
  readonly stage: Stage;
  private readonly canvas: HTMLCanvasElement;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private readonly dest: MediaStreamAudioDestinationNode | null = null;
  private readonly recorder: MediaRecorder | null = null;
  private readonly chunks: Blob[] = [];
  private readonly type: string;
  private phase: ClipPhase = 'countdown';
  private readonly startT = performance.now();
  private recStartT = 0;
  private lastRenderT = 0;
  private recorded = 0;
  private result: ClipResult | null = null;
  private disposed = false;

  constructor(
    ctx: AudioContext,
    mixBus: AudioNode,
    live: Stage,
    private readonly opts: ClipOptions,
    private readonly onState: (s: ClipState) => void,
    private readonly onDone: (r: ClipResult | null) => void,
  ) {
    this.canvas = document.createElement('canvas');
    const octx = this.canvas.getContext('2d', { alpha: false });
    if (!octx) throw new Error('Canvas 2D is not available');
    this.overlayCtx = octx;
    this.stage = new Stage(this.canvas);
    this.stage.setExactSize(opts.size.w, opts.size.h);
    this.stage.syncLook(live);

    const videoTracks = this.canvas.captureStream(RENDER_FPS).getVideoTracks();
    const stream = new MediaStream(videoTracks);
    if (!opts.visualsOnly) {
      this.dest = ctx.createMediaStreamDestination();
      mixBus.connect(this.dest);
      for (const tr of this.dest.stream.getAudioTracks()) stream.addTrack(tr);
    }
    this.type = typeof MediaRecorder !== 'undefined' ? pickMimeType((t) => MediaRecorder.isTypeSupported(t)) : '';
    try {
      this.recorder = new MediaRecorder(
        stream,
        this.type ? { mimeType: this.type, videoBitsPerSecond: clipBitrate(opts.size) } : undefined,
      );
      this.recorder.ondataavailable = (e) => {
        if (e.data.size) this.chunks.push(e.data);
      };
      this.recorder.onstop = () => this.finish();
      this.recorder.onerror = () => this.fail();
    } catch {
      this.recorder = null;
      queueMicrotask(() => this.fail());
    }
  }

  /** The canvas being recorded, so the recording screen can show it. */
  get view(): HTMLCanvasElement {
    return this.canvas;
  }

  /** Called once per App frame. Renders the clip stage (throttled to 30 fps) and runs the phase clock. */
  renderFrame(frame: StageFrame, t: number): void {
    if (this.phase === 'preview' || this.phase === 'error') return;
    if (t - this.lastRenderT >= 1000 / RENDER_FPS) {
      this.lastRenderT = t;
      this.stage.events(frame.a.f, t, frame.s, frame.dim);
      this.stage.render(frame);
      this.drawOverlay();
    }
    this.clock(t);
  }

  private clock(t: number): void {
    if (this.phase === 'countdown') {
      const left = COUNTDOWN_MS - (t - this.startT);
      if (left <= 0) {
        this.phase = 'recording';
        this.recStartT = t;
        this.recorder?.start();
      }
      this.onState({
        phase: 'countdown',
        progress: Math.max(0, Math.min(1, left / COUNTDOWN_MS)),
        webm: isWebm(this.type),
      });
      return;
    }
    if (this.phase === 'recording') {
      const elapsed = (t - this.recStartT) / 1000;
      this.recorded = Math.min(elapsed, this.opts.durationSec);
      const progress = Math.max(0, Math.min(1, elapsed / this.opts.durationSec));
      this.onState({ phase: 'recording', progress, webm: isWebm(this.type) });
      if (elapsed >= this.opts.durationSec && this.recorder?.state === 'recording') this.recorder.stop();
    }
  }

  // ---------------------------------------------------------------- overlay

  /** Share of the picture's height the song caption takes at the bottom, so the band can stand above it. */
  get captionShare(): number {
    const { w, h } = this.opts.size;
    return (w * 0.195) / h;
  }

  /** The song on a yellow label and the BEAT LAB tag, printed along the bottom. */
  private drawOverlay(): void {
    const c = this.overlayCtx;
    const { w, h } = this.opts.size;
    const u = w / 460; // the caption is drawn for a 460 px wide picture and scaled up
    const pad = 16 * u;
    const base = h - pad;
    c.save();
    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    c.lineJoin = 'round';

    // BEAT LAB, misprinted, tilted into the corner.
    c.font = `${17 * u}px 'Dela Gothic One', sans-serif`;
    const tagW = c.measureText('BEAT LAB').width + 20 * u;
    c.save();
    c.translate(w - pad - tagW / 2, base - 18 * u);
    c.rotate(-0.07);
    c.fillStyle = '#0B0A10';
    c.fillRect(-tagW / 2, -18 * u, tagW, 36 * u);
    c.fillStyle = '#2F6BFF';
    c.fillText('BEAT LAB', -tagW / 2 + 8 * u, 7.5 * u);
    c.fillStyle = '#FF2E93';
    c.fillText('BEAT LAB', -tagW / 2 + 12 * u, 5.5 * u);
    c.fillStyle = '#F3EEE3';
    c.fillText('BEAT LAB', -tagW / 2 + 10 * u, 6.5 * u);
    c.restore();

    const room = w - 2 * pad - tagW - 14 * u;
    const fit = (text: string, max: number): string => {
      if (c.measureText(text).width <= max) return text;
      let n = text.length;
      while (n > 1 && c.measureText(text.slice(0, n) + '…').width > max) n--;
      return text.slice(0, n).trimEnd() + '…';
    };
    const title = fit(this.opts.title || 'BEAT LAB', room - 22 * u);
    const titleW = c.measureText(title).width;
    c.font = `700 ${14 * u}px 'Archivo Variable', sans-serif`;
    const artist = fit(this.opts.artist, room - 22 * u);
    const boxW = Math.max(titleW, artist ? c.measureText(artist).width : 0) + 22 * u;
    const boxH = (artist ? 56 : 37) * u;
    c.fillStyle = '#FFE23B';
    c.fillRect(pad, base - boxH, boxW, boxH);
    c.lineWidth = 2 * u;
    c.strokeStyle = '#0B0A10';
    c.strokeRect(pad, base - boxH, boxW, boxH);
    c.fillStyle = '#0B0A10';
    if (artist) c.fillText(artist, pad + 11 * u, base - 12 * u);
    c.font = `${17 * u}px 'Dela Gothic One', sans-serif`;
    c.fillText(title, pad + 11 * u, base - boxH + 24 * u);
    c.restore();
  }

  // ---------------------------------------------------------------- output

  private finish(): void {
    if (this.disposed) return; // stopped by a discard: there is nobody left to show it to
    const type = this.recorder?.mimeType || this.type || 'video/webm';
    const blob = new Blob(this.chunks, { type });
    const url = URL.createObjectURL(blob);
    this.result = { blob, url, type, webm: isWebm(type), seconds: Math.max(1, Math.round(this.recorded)) };
    this.phase = 'preview';
    this.onState({ phase: 'preview', progress: 1, webm: this.result.webm });
    this.onDone(this.result);
  }

  private fail(): void {
    if (this.phase === 'error') return;
    this.phase = 'error';
    this.onState({ phase: 'error', progress: 0, webm: false });
    this.onDone(null);
  }

  /** Finish early (stopped before the ring filled): stop the recorder → onstop → preview. */
  stop(): void {
    if (this.phase === 'recording' && this.recorder?.state === 'recording') this.recorder.stop();
  }

  /** Share the clip if the platform can, otherwise download it. */
  async share(): Promise<void> {
    if (!this.result) return;
    const name = clipFileName(this.opts.title, new Date(), this.result.type);
    const file = new File([this.result.blob], name, { type: this.result.type });
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    if (nav.canShare?.({ files: [file] }) && nav.share) {
      try {
        await nav.share({ files: [file], title: this.opts.title });
        return;
      } catch {
        /* cancelled or unsupported — fall through to download */
      }
    }
    this.save();
  }

  /** Download the clip. */
  save(): void {
    if (!this.result) return;
    const a = document.createElement('a');
    a.href = this.result.url;
    a.download = clipFileName(this.opts.title, new Date(), this.result.type);
    a.click();
  }

  /** Stop and release everything (discard, or teardown on song change). */
  dispose(): void {
    this.disposed = true;
    try {
      if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    } catch {
      /* ignore */
    }
    this.dest?.disconnect();
    if (this.result) URL.revokeObjectURL(this.result.url);
    this.phase = 'error';
  }
}
