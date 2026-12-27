export type SourceId = 'file' | 'mic' | 'tab';
export type MoodId = 'hype' | 'grit' | 'dreamy' | 'brooding';
export type Layout = 'desktop' | 'tablet' | 'mobile';
export type LyricStyle = 'stamp' | 'shake' | 'float' | 'type';
export type MotionPref = 'system' | 'on' | 'off';
/** What the Now Playing stage shows: the classic visuals, or the 3D band. */
export type StageMode = 'visuals' | 'band';
/** Band mode: four players and two dancers, or all six playing. */
export type Lineup = 'mix' | 'full';
export type Quality = 'auto' | 'high' | 'low';
export type Status = 'ready' | 'listening' | 'paused' | 'no-signal' | 'blocked';
export type CardId =
  | 'perm-mic'
  | 'perm-tab'
  | 'err-mic-denied'
  | 'err-mic-missing'
  | 'err-tab-noaudio'
  | 'err-tab-unsupported'
  | 'err-file'
  | 'keys';

/** One frame of audio features. All levels are normalised to 0..1 unless noted. */
export interface Features {
  /** A kick-like onset landed this frame. */
  beat: boolean;
  /** The onset was well above the running threshold. */
  strong: boolean;
  /** A mid-band (snare/clap) onset landed this frame. */
  snare: boolean;
  /** This beat replaced a weaker one inside the refractory window. */
  replaced: boolean;
  /** Hi-hat sparkle count, 0..8. */
  spark: number;
  /** Kick-band envelope: fast attack, 120 ms release. */
  pulse: number;
  mids: number;
  highs: number;
  /** Long-window loudness, normalised against this song's own range. */
  intensity: number;
  /** RMS level in dBFS. */
  db: number;
  /** No signal for more than four seconds. */
  silent: boolean;
  /** Eight log-spaced band levels. */
  bands: Float32Array;
}

/** Everything the renderer reads about the audio for one frame. */
export interface Analysis {
  f: Features;
  /** 48 log-spaced spectrum bars with fall-off. */
  bars: Float32Array;
  /** Peak caps for the bars. */
  peaks: Float32Array;
  /** 160-point "plucked string" waveform. */
  wave: Float32Array;
}

export interface FxFlags {
  cuts: boolean;
  plates: boolean;
  letters: boolean;
  stamps: boolean;
  lyrics: boolean;
  dancers: boolean;
  slices: boolean;
  grain: boolean;
}

export interface TrackMeta {
  title?: string;
  artist?: string;
  album?: string;
  year?: string;
  fmt?: string;
  mb?: string;
}

export interface Toast {
  msg: string;
  tone: 'info' | 'warn';
}

/** Clip recorder UI state (Phase 3). */
export interface ClipUi {
  phase: 'idle' | 'countdown' | 'recording' | 'preview' | 'error';
  /** Countdown 1→0, then recording 0→1. */
  progress: number;
  /** Object URL of the finished clip, for the preview <video>. */
  url: string | null;
  /** WebM result — warn that it may not post to some social apps. */
  webm: boolean;
  aspect: '9:16' | '1:1';
  /** Seconds asked for while recording, then seconds actually captured. */
  seconds: number;
  /** Pixel size of the video. */
  w: number;
  h: number;
  /** The clip was recorded with its sound. */
  sound: boolean;
  /** It started just before the song's drop. */
  drop: boolean;
}

export interface AppState {
  /** `live` is Now playing (the stage), `input` the Live input page. Settings opens over any of them. */
  screen: 'cover' | 'live' | 'library' | 'input';
  leaving: boolean;
  source: SourceId | null;
  playing: boolean;
  requesting: SourceId | null;
  micDenied: boolean;
  card: CardId | null;
  /** The Settings page is open. */
  settings: boolean;
  hud: boolean;
  dim: number;
  auto: boolean;
  queued: number;
  dose: number;
  stageMode: StageMode;
  lineup: Lineup;
  /** The Mix panel (look, dose, crew/lyrics/calm) is open. */
  mix: boolean;
  toast: Toast | null;
  motion: MotionPref;
  reduce: boolean;
  strict: boolean;
  fx: FxFlags;
  mood: MoodId | null;
  /** The on-device model's read has taken over from the quick rule-based read. */
  aiActive: boolean;
  /** Setting: use the on-device AI mood model (falls back to the quick read if off or unavailable). */
  aiMood: boolean;
  /** Setting: tint the dimension's ink plates toward the embedded cover art's colours. */
  coverColours: boolean;
  bpm: number;
  lyricSrc: string;
  lyricsOnline: boolean;
  syncMs: number | null;
  meta: TrackMeta;
  hasArt: boolean;
  title: string;
  timeL: string;
  timeR: string;
  scrub: number;
  scrubMax: number;
  autoHide: boolean;
  shortcuts: boolean;
  quality: Quality;
  idle: boolean;
  clean: boolean;
  layout: Layout;
  status: Status;
  flashes: number;
  clamps: number;
  scale: number;
  suspended: boolean;
  dragging: boolean;
  /** Clip recorder (Phase 3). */
  clip: ClipUi;
  /** Record the clip without audio (copyright-safe option). */
  visualsOnly: boolean;
}
