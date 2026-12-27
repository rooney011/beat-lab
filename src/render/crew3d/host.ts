/**
 * Loads the 3D crew once and shares it between the live stage and the clip stage. three.js and the
 * characters sit in their own chunk that is only fetched when the crew is first needed.
 */
import type { Crew3D } from './crew3d';

type Status = 'idle' | 'loading' | 'ready' | 'failed';

/** Dev-server only: `#crew3d` accepts software 3D in Visuals mode, for previews without a graphics card. */
const FORCE = import.meta.env.DEV && location.hash.includes('crew3d');

/** Browsers draw WebGL on the processor when there is no usable graphics card, and only the name says so. */
function isSoftware(gl: WebGL2RenderingContext): boolean {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
}

class CrewHost {
  status: Status = 'idle';
  /** 3D works, but without a graphics card: too slow for the mini dancers, fine as a chosen Band mode. */
  software = false;
  private crew: Crew3D | null = null;

  /** Start loading if needed. `band` accepts software rendering; the mini dancers do not. */
  private load(band: boolean): void {
    if (this.status !== 'idle' || (this.software && !band)) return;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'high-performance' });
    if (!gl) {
      this.status = 'failed';
      return;
    }
    this.software = !FORCE && isSoftware(gl);
    if (this.software && !band) {
      // Not needed yet: give the context back until Band mode asks for it.
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return;
    }
    const context = gl;
    this.status = 'loading';
    import('./crew3d')
      .then((m) => m.Crew3D.create(canvas, context))
      .then((crew) => {
        this.crew = crew;
        this.status = 'ready';
      })
      .catch((err: unknown) => {
        console.error(err);
        this.status = 'failed';
      });
  }

  /** The crew if it can draw right now, else null (loading starts on the first call). */
  get(band: boolean): Crew3D | null {
    this.load(band);
    if (!this.crew || this.crew.lost || (this.software && !band)) return null;
    return this.crew;
  }

  /** Whether the flat 2D dancers should stand in for the 3D ones. */
  get flat(): boolean {
    return this.software || this.status === 'failed' || !!this.crew?.lost;
  }
}

export const crew3d = new CrewHost();
