/**
 * Listens for the singer and fits the lyrics to them, off the main thread. Pure DSP, like the analysis
 * worker: no eval, no WASM, no network. One job per worker; listen.ts ends it afterwards.
 */
import { alignWords, type Aligned } from './align';
import type { LyricLine } from './lrc';
import { readVoice, VOICE_RATE } from './voice';

export interface VoiceRequest {
  left: Float32Array;
  right: Float32Array;
  lines: LyricLine[];
  movable: boolean;
}

// Typed with the DOM lib, like the analysis worker: cast to the small part of a worker that is used.
const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<VoiceRequest>) => void) | null;
  postMessage(msg: Aligned): void;
};

ctx.onmessage = ({ data }) =>
  ctx.postMessage(alignWords(data.lines, readVoice(data.left, data.right, VOICE_RATE), data.movable));
