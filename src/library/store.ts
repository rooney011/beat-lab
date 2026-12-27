import { computed, effect, signal } from '@preact/signals';
import {
  deleteTrack,
  getAllFolders,
  getAllTracks,
  getAnalysis,
  getCover,
  getPlayState,
  putAnalysis,
  putCoverOnce,
  putFolder,
  putPlayState,
  putTrack,
  putTracks,
} from './db';
import {
  deleteImport,
  ensurePermission,
  fileForTrack,
  fileHashOf,
  requestPersistence,
  sha256Hex,
  storageEstimate,
  storeImport,
} from './files';
import { AnalysisRunner } from './analysis';
import { planTransition, type TransitionPlan } from '../analysis/mix';
import { type EnergyArc, orderByArc, type OrderItem } from '../analysis/order';
import { measuredGainDb, replayGainDb } from './loudness';
import { traitsOf } from './traits';
import type { MoodId } from '../types';
import { parseMeta } from './meta';
import {
  clearAround,
  currentId as queueCurrentId,
  emptyQueue,
  enqueue,
  move as queueMoveItem,
  next as queueNext,
  playNow,
  previous as queuePrevious,
  type QueueState,
  removeAt,
  type RepeatMode,
  setRepeat,
  setShuffle,
} from './queue';
import { searchTracks } from './search';
import { type DirHandleLike, type ScanEntry, type ScanStat, walk } from './scan';
import { makeCover } from './thumb';
import type { LinkedFolder, PersistedPlayState, Track, TrackAnalysis } from './types';

export type LibraryView = 'albums' | 'artists' | 'songs' | 'queue' | 'search';

export interface ScanProgress {
  done: number;
  /** 0 when the total isn't known yet (folder scans count as they walk). */
  total: number;
  label: string;
}

/** What the library needs to know about the app around it. */
export interface Host {
  /** The current queue song: playing, paused, or only remembered from last time. */
  play: 'playing' | 'paused' | 'off';
  /** Setting: take colours from cover art. */
  coverColours: boolean;
}

// ---------------------------------------------------------------- state

export const tracks = signal<Track[]>([]);
export const folders = signal<LinkedFolder[]>([]);
export const view = signal<LibraryView>('albums');
export const query = signal('');
export const albumKey = signal<string | null>(null);
export const scan = signal<ScanProgress | null>(null);
export const storage = signal<{ usage: number; quota: number } | null>(null);
export const loaded = signal(false);
/** The artist whose albums are open (artists with one album go straight to it). */
export const artistName = signal<string | null>(null);
export const host = signal<Host>({ play: 'off', coverColours: true });

export const folderPickerSupported =
  typeof window !== 'undefined' &&
  typeof (window as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';

export const results = computed(() => searchTracks(tracks.value, query.value));

export function setHost(h: Host): void {
  const cur = host.value;
  if (cur.play !== h.play || cur.coverColours !== h.coverColours) host.value = h;
}

/** Short messages go through the app's own toast. */
let notify: (msg: string) => void = () => {};
export function setNotify(fn: (msg: string) => void): void {
  notify = fn;
}

let cancelled = false;
export function cancelScan(): void {
  cancelled = true;
}

// ---------------------------------------------------------------- grouping helpers

const SEP = '\u001f';
export function trackAlbumKey(t: Track): string {
  return `${t.albumArtist || t.artist || 'Unknown Artist'}${SEP}${t.album || 'Unknown Album'}`;
}
export function splitAlbumKey(key: string): { artist: string; album: string } {
  const [artist, album] = key.split(SEP);
  return { artist, album };
}

// ---------------------------------------------------------------- load

export async function initLibrary(): Promise<void> {
  if (loaded.value) return;
  const [all, fs, est] = await Promise.all([getAllTracks(), getAllFolders(), storageEstimate()]);
  tracks.value = all;
  folders.value = fs;
  storage.value = est;
  loaded.value = true;
  void fillTraits();
}

/** Change stored tracks, on screen and in the database. */
function patchTracks(patches: Map<string, Partial<Track>>): void {
  if (!patches.size) return;
  const changed: Track[] = [];
  tracks.value = tracks.value.map((t) => {
    const p = patches.get(t.id);
    if (!p) return t;
    const next = { ...t, ...p };
    changed.push(next);
    return next;
  });
  void putTracks(changed);
}

/** Songs analysed before tempo, key and energy were kept on the track: copy them over once. */
async function fillTraits(): Promise<void> {
  const patches = new Map<string, Partial<Track>>();
  for (const t of tracks.value) {
    if (t.energy !== undefined) continue;
    const a = await getAnalysis(t.id);
    if (a) patches.set(t.id, traitPatch(t, a, t.loudness?.lufs));
  }
  patchTracks(patches);
}

function traitPatch(t: Track, a: TrackAnalysis, lufs?: number): Partial<Track> {
  const traits = traitsOf(a, lufs);
  // A mood that was heard while the song played always beats the estimate from the file.
  return !a.mood || (t.mood && t.moodBy !== 'guess') ? traits : { ...traits, mood: a.mood.id, moodBy: 'guess' };
}

/** The app read a library song's mood while it played: remember it. The model's read outranks the quick one. */
export function noteMood(id: string, mood: MoodId, ai: boolean): void {
  const t = trackById(id);
  const by = ai ? 'ai' : 'quick';
  if (!t || (!ai && t.moodBy === 'ai') || (t.mood === mood && t.moodBy === by)) return;
  patchTracks(new Map([[id, { mood, moodBy: by }]]));
}

async function refreshStorage(): Promise<void> {
  storage.value = await storageEstimate();
}

// ---------------------------------------------------------------- ingest (import + folder scan)

const BATCH = 20;

function existingHashes(): Set<string> {
  return new Set(tracks.value.map((t) => t.fileHash));
}

/** Build and persist one track from a File, sharing its cover by image hash. Returns null on skip. */
async function ingestFile(file: File, base: Partial<Track>, hashes: Set<string>): Promise<Track | null> {
  const fileHash = await fileHashOf(file);
  if (hashes.has(fileHash)) return null;
  hashes.add(fileHash);

  const meta = await parseMeta(file);

  let coverId: string | undefined;
  if (meta.picture && meta.picture.data.length > 0) {
    coverId = await sha256Hex(meta.picture.data as BufferSource);
    const blobs = await makeCover(meta.picture.data, meta.picture.format);
    if (blobs) await putCoverOnce({ id: coverId, thumb: blobs.thumb, full: blobs.full });
    else coverId = undefined;
  }

  const title = meta.title || file.name.replace(/\.[a-z0-9]+$/i, '');
  const artist = meta.artist || 'Unknown Artist';
  const track: Track = {
    id: base.id ?? crypto.randomUUID(),
    source: base.source ?? 'import',
    folderId: base.folderId,
    path: base.path,
    opfsName: base.opfsName,
    inDb: base.inDb,
    fileHash,
    size: file.size,
    lastModified: file.lastModified,
    title,
    artist,
    album: meta.album || 'Unknown Album',
    albumArtist: meta.albumArtist || artist,
    trackNo: meta.trackNo,
    discNo: meta.discNo,
    year: meta.year,
    duration: meta.duration,
    coverId,
    replayGain: meta.replayGain,
    addedAt: Date.now(),
    playCount: 0,
  };
  return track;
}

async function runIngest(
  entries:
    { file(): Promise<File>; base: Partial<Track> }[] | AsyncIterable<{ file(): Promise<File>; base: Partial<Track> }>,
  total: number,
  label: string,
): Promise<void> {
  cancelled = false;
  const hashes = existingHashes();
  let done = 0;
  let added = 0;
  let firstEver = tracks.value.length === 0;
  const pending: Track[] = [];
  scan.value = { done, total, label };

  const flush = async (): Promise<void> => {
    if (!pending.length) return;
    const batch = pending.splice(0, pending.length);
    await putTracks(batch);
    tracks.value = [...tracks.value, ...batch];
  };

  for await (const entry of entries) {
    if (cancelled) break;
    let track: Track | null;
    try {
      const file = await entry.file();
      // Imports keep their own copy; do it before building the track so opfsName is recorded.
      if ((entry.base.source ?? 'import') === 'import') {
        const id = entry.base.id ?? crypto.randomUUID();
        const where = await storeImport(id, file);
        track = await ingestFile(file, { ...entry.base, id, ...where }, hashes);
        if (!track) await deleteImport({ ...(entry.base as Track), id, ...where } as Track);
      } else {
        track = await ingestFile(file, entry.base, hashes);
      }
    } catch {
      track = null;
    }
    if (track) {
      pending.push(track);
      added++;
      if (pending.length >= BATCH) await flush();
    }
    done++;
    scan.value = { done, total: Math.max(total, done), label };
    if (firstEver && tracks.value.length + pending.length > 0) {
      firstEver = false;
      void requestPersistence().then(refreshStorage);
    }
  }
  await flush();
  scan.value = null;
  notify(added ? `${added} ${added === 1 ? 'song' : 'songs'} added` : 'No new songs found');
  void refreshStorage();
}

// ---------------------------------------------------------------- public actions

export async function importFiles(fileList: FileList | File[]): Promise<void> {
  const files = Array.from(fileList).filter((f) => /\.(mp3|m4a|aac|flac|ogg|opus|wav)$/i.test(f.name));
  if (!files.length) {
    notify('None of those are songs BEAT LAB can play');
    return;
  }
  await runIngest(
    files.map((f) => ({ file: () => Promise.resolve(f), base: { source: 'import' as const } })),
    files.length,
    'Importing',
  );
}

export async function linkFolder(): Promise<void> {
  const pick = (
    window as { showDirectoryPicker?: (o?: { id?: string; mode?: string }) => Promise<FileSystemDirectoryHandle> }
  ).showDirectoryPicker;
  if (!pick) return;
  let handle: FileSystemDirectoryHandle;
  try {
    handle = await pick({ id: 'music', mode: 'read' });
  } catch {
    return; // user cancelled
  }
  const folder: LinkedFolder = { id: crypto.randomUUID(), name: handle.name, handle, lastScanAt: Date.now() };
  await putFolder(folder);
  folders.value = [...folders.value, folder];
  await scanFolder(folder);
}

async function scanFolder(folder: LinkedFolder): Promise<void> {
  if (!(await ensurePermission(folder.handle))) return;
  async function* entries(): AsyncGenerator<{ file(): Promise<File>; base: Partial<Track> }> {
    for await (const e of walk(folder.handle as unknown as DirHandleLike)) {
      yield {
        file: (e as ScanEntry).getFile,
        base: {
          source: 'folder',
          folderId: folder.id,
          path: (e as ScanEntry).path,
          id: `${folder.id}:${(e as ScanEntry).path}`,
        },
      };
    }
  }
  await runIngest(entries(), 0, `Scanning ${folder.name}`);
  await putFolder({ ...folder, lastScanAt: Date.now() });
}

/** A linked folder reconnected after a reload (needs a user gesture for the permission prompt). */
export async function reconnectFolder(folderId: string): Promise<void> {
  const folder = folders.value.find((f) => f.id === folderId);
  if (folder) await scanFolder(folder);
}

export async function removeTrack(track: Track): Promise<void> {
  await deleteTrack(track.id);
  if (track.source === 'import') await deleteImport(track);
  tracks.value = tracks.value.filter((t) => t.id !== track.id);
  const at = queue.value.order.indexOf(track.id);
  if (at >= 0 && at !== queue.value.index) queueRemove(at);
  if (track.source === 'import') void refreshStorage();
}

// ---------------------------------------------------------------- playback / queue

/** The display metadata the library already resolved, so playback shows the real title, not the OPFS file name. */
export interface PlayMeta {
  title: string;
  artist: string;
  album: string;
  year?: number;
  /** The song's stored cover, read only when the file's own tags don't give one. */
  art?: () => Promise<Blob | undefined>;
}

/** A planned beat-matched hand-off: the plan plus both tracks' beat grids for runtime phase-locking. */
export interface TransitionLink {
  plan: TransitionPlan;
  gridA: Float32Array;
  gridB: Float32Array;
}

/** What the host app provides so the library queue can drive the deck engine. */
export interface Transport {
  /**
   * `focus` brings the Now Playing stage forward — set only for an explicit pick, not auto-advance.
   * When `transition` is given, the hand-off is beat-matched instead of a plain crossfade.
   */
  play(
    file: File,
    deck: { id: string; gainDb: number },
    crossfadeSec: number,
    startSec: number,
    meta?: PlayMeta,
    focus?: boolean,
    transition?: TransitionLink,
  ): void;
  seek(seconds: number): void;
  position(): number;
  duration(): number;
  setGain(db: number): void;
}

export const queue = signal<QueueState>(emptyQueue());
export const nowPlayingId = signal<string | null>(null);
/** The mood-and-energy order the queue is in, until something else changes it. */
export const queueArc = signal<EnergyArc | null>(null);
export const crossfadeSec = signal(4);
/** Auto-mix: beat-match hand-offs between analysed, tempo-compatible tracks (Phase 4.1). */
export const autoMix = signal(true);
export function setAutoMix(on: boolean): void {
  autoMix.value = on;
  void computePending();
  persistSoon();
}
/** The playing track's stored analysis (null until it's analysed). Drives the 2.3 script + 2.4 seek bar. */
export const nowPlayingAnalysis = signal<TrackAnalysis | null>(null);

let transport: Transport | null = null;
let resumeId: string | null = null;
let resumePosition = 0;

function trackById(id: string): Track | undefined {
  return tracks.value.find((t) => t.id === id);
}

function metaOf(track: Track | undefined): PlayMeta | undefined {
  if (!track) return undefined;
  const { title, artist, album, year, coverId } = track;
  const art = coverId
    ? () =>
        getCover(coverId).then(
          (c) => c?.full,
          () => undefined,
        )
    : undefined;
  return { title, artist, album, year, art };
}

/** Best-known loudness trim: a measurement first, then a ReplayGain tag, else 0 dB. */
function gainDbFor(track: Track): number {
  if (track.loudness) return measuredGainDb(track.loudness);
  if (track.replayGain?.track !== undefined) return replayGainDb(track.replayGain.track, track.replayGain.trackPeak);
  return 0;
}

function bumpPlayCount(id: string): Track | undefined {
  const track = trackById(id);
  if (!track) return undefined;
  const updated: Track = { ...track, playCount: track.playCount + 1, lastPlayedAt: Date.now() };
  void putTrack(updated);
  tracks.value = tracks.value.map((t) => (t.id === id ? updated : t));
  return updated;
}

// persistence
let saveTimer: ReturnType<typeof setTimeout> | null = null;
// Throttle, not debounce: the 500 ms crossfade watcher calls this constantly, and a debounce would
// keep resetting and never fire. Coalesce into one write every 1.5 s, reading the latest state then.
function persistSoon(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    savePlayState();
  }, 1500);
}
function savePlayState(): void {
  const q = queue.value;
  const state: PersistedPlayState = {
    order: q.order,
    index: q.index,
    history: q.history,
    shuffle: q.shuffle,
    repeat: q.repeat,
    position: transport?.position() ?? resumePosition,
    crossfadeSec: crossfadeSec.value,
    autoMix: autoMix.value,
  };
  void putPlayState(state);
}

// crossfade watcher: near a track's end, start the next one so they overlap
let watcher: ReturnType<typeof setInterval> | null = null;
let crossfadedFrom: string | null = null;
function startWatcher(): void {
  if (watcher) return;
  watcher = setInterval(() => {
    const t = transport;
    if (!t) return;
    persistSoon();
    const id = nowPlayingId.value;
    const cross = crossfadeSec.value;
    const dur = t.duration();
    if (!id || crossfadedFrom === id || !hasNext()) return;
    if (pending && pending.fromId === id && t.position() >= pending.plan.outStart) {
      // Beat-matched hand-off: start the planned transition at its mix-out point.
      crossfadedFrom = id;
      const link = pending;
      pending = null;
      void advance(0, link);
    } else if (cross > 0 && dur > 0 && dur - t.position() <= cross) {
      crossfadedFrom = id;
      void advance(cross);
    }
  }, 500);
}
function stopWatcher(): void {
  if (watcher) clearInterval(watcher);
  watcher = null;
}

function hasNext(): boolean {
  return queueCurrentId(queueNext(queue.value)) !== null;
}

// The beat-matched hand-off planned for the current track's end, or null (→ plain crossfade).
let pending: (TransitionLink & { fromId: string }) | null = null;
async function computePending(): Promise<void> {
  pending = null;
  const fromId = nowPlayingId.value;
  const nextId = queueCurrentId(queueNext(queue.value));
  if (!autoMix.value || !fromId || !nextId) return;
  const [a, b] = await Promise.all([getAnalysis(fromId), getAnalysis(nextId)]);
  // Bail if the current track changed while we were reading, or either track isn't analysed.
  if (!a || !b || nowPlayingId.value !== fromId) return;
  const plan = planTransition(a, b);
  if (plan) pending = { plan, gridA: a.beats, gridB: b.beats, fromId };
}

async function playCurrent(cross: number, focus = false, transition?: TransitionLink): Promise<void> {
  const id = queueCurrentId(queue.value);
  nowPlayingId.value = id;
  if (!id || !transport) {
    stopWatcher();
    return;
  }
  const file = await fileForTrack(trackById(id) ?? ({ id } as Track));
  if (!file) {
    // Skip an unplayable track.
    queue.value = queueNext(queue.value);
    if (queueCurrentId(queue.value)) return playCurrent(cross, focus);
    nowPlayingId.value = null;
    stopWatcher();
    return;
  }
  const track = bumpPlayCount(id);
  crossfadedFrom = null;
  const startSec = id === resumeId ? resumePosition : 0;
  resumeId = null;
  resumePosition = 0;
  transport.play(file, { id, gainDb: track ? gainDbFor(track) : 0 }, cross, startSec, metaOf(track), focus, transition);
  startWatcher();
  persistSoon();
  // The background runner measures the playing track first (its priority), applying the trim when
  // the measurement lands; no need to kick it off here beyond keeping its context fresh.
  syncAnalysis();
  // Plan the next beat-matched hand-off for this new current track.
  void computePending();
}

async function advance(cross: number, transition?: TransitionLink): Promise<void> {
  queue.value = queueNext(queue.value);
  if (queueCurrentId(queue.value) === null) {
    stopWatcher();
    nowPlayingId.value = null;
    persistSoon();
    return;
  }
  await playCurrent(cross, false, transition);
}

/** Play a track now, seeding the queue from the list it was shown in. */
export async function playTrack(track: Track, contextIds?: string[]): Promise<void> {
  const ids = contextIds && contextIds.length ? contextIds : [track.id];
  queue.value = playNow(queue.value, ids, track.id, Math.random);
  queueArc.value = null;
  // An explicit pick jumps to Now Playing; later auto-advances/skips leave the current screen alone.
  await playCurrent(0, true);
}

/** Play a whole list shuffled now — the album/artist "Shuffle" button; turns the shuffle toggle on. */
export async function shufflePlay(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const start = ids[Math.floor(Math.random() * ids.length)];
  queue.value = playNow({ ...queue.value, shuffle: true }, ids, start, Math.random);
  queueArc.value = null;
  await playCurrent(0, true);
}

/** Jump to a song in the queue, leaving the order alone. */
export async function playQueued(at: number): Promise<void> {
  const q = queue.value;
  const id = q.order[at];
  if (!id) return;
  queue.value = { ...q, index: at, history: [...q.history, id] };
  await playCurrent(0, true);
}

export function queueAdd(track: Track): void {
  const next = enqueue(queue.value, track.id);
  if (next === queue.value) {
    notify(`${track.title} is already in the queue`);
    return;
  }
  queue.value = next;
  queueArc.value = null;
  persistSoon();
  notify(`Added to the queue: ${track.title}`);
}

export function queueMove(from: number, to: number): void {
  const next = queueMoveItem(queue.value, from, to);
  if (next === queue.value) return;
  queue.value = next;
  queueArc.value = null;
  persistSoon();
}

/** Take a song out of the queue. The current one stays: skip it instead. */
export function queueRemove(at: number): void {
  if (at === queue.value.index) return;
  queue.value = removeAt(queue.value, at);
  persistSoon();
}

/** Clear everything but the song that is on. */
export function queueClear(): void {
  const on = host.value.play !== 'off';
  queue.value = clearAround(on ? queue.value : { ...queue.value, index: -1 });
  if (!on) nowPlayingId.value = null;
  queueArc.value = null;
  persistSoon();
}

export function nextTrack(): void {
  // A manual skip switches now; the crossfade is only for tracks that run out on their own.
  void advance(0);
}

export function previousTrack(): void {
  if ((transport?.position() ?? 0) > 3) {
    transport?.seek(0);
    return;
  }
  queue.value = queuePrevious(queue.value);
  void playCurrent(0);
}

/** The host calls this when the current track ends on its own. Returns true if the queue advanced. */
export function onQueueEnded(): boolean {
  if (!hasNext() && queue.value.repeat === 'off') {
    nowPlayingId.value = null;
    stopWatcher();
    persistSoon();
    return false;
  }
  void advance(0); // a crossfade, if any, already happened before the end
  return true;
}

/** A direct file open took over: drop the queue. */
export function onExternalPlay(): void {
  queue.value = emptyQueue();
  queueArc.value = null;
  nowPlayingId.value = null;
  stopWatcher();
  persistSoon();
}

export function toggleShuffle(): void {
  queue.value = setShuffle(queue.value, !queue.value.shuffle, Math.random);
  queueArc.value = null;
  persistSoon();
}

export function cycleRepeat(): void {
  const modes: RepeatMode[] = ['off', 'all', 'one'];
  const i = modes.indexOf(queue.value.repeat);
  queue.value = setRepeat(queue.value, modes[(i + 1) % modes.length]);
  persistSoon();
}

export function setCrossfade(sec: number): void {
  crossfadeSec.value = Math.max(0, Math.min(12, Math.round(sec)));
  persistSoon();
}

/** The arrangement search grows with the square of the queue, so it only takes on this many songs at once. */
export const ARC_LIMIT = 120;

/**
 * Reorder the upcoming queue along an energy arc (docs/ROADMAP.md §4.2). Analysed tracks are ordered
 * by the beam search; unanalysed ones keep their place at the end. The current track stays put.
 */
export async function reorderByArc(arc: EnergyArc): Promise<void> {
  const q = queue.value;
  const ahead = q.order.slice(q.index + 1);
  const upcoming = ahead.slice(0, ARC_LIMIT);
  if (upcoming.length < 2) return;
  const items: OrderItem[] = [];
  const unanalysed: string[] = [];
  for (const id of upcoming) {
    const a = await getAnalysis(id);
    if (a && a.beats.length) {
      items.push({
        id,
        bpm: a.bpm || 120,
        camelot: a.key?.camelot,
        energy: trackById(id)?.energy ?? 0.5,
        mood: a.mood ? { arousal: a.mood.arousal, valence: a.mood.valence } : undefined,
        artist: trackById(id)?.artist ?? '',
      });
    } else {
      unanalysed.push(id);
    }
  }
  // The queue may have moved on while the analyses were read.
  if (items.length < 2 || queue.value !== q) return;
  const ordered = orderByArc(items, arc);
  const rest = ahead.slice(ARC_LIMIT);
  queue.value = { ...q, order: [...q.order.slice(0, q.index + 1), ...ordered, ...unanalysed, ...rest] };
  queueArc.value = arc;
  persistSoon();
  void computePending();
}

export function setTransport(t: Transport): void {
  transport = t;
  void restorePlayState();
  if (typeof window !== 'undefined') window.addEventListener('pagehide', savePlayState);
}

/** Run `cb` whenever the queue, crossfade length or now-playing track changes (for host chrome). */
export function subscribePlayback(cb: () => void): () => void {
  return effect(() => {
    void queue.value;
    void crossfadeSec.value;
    void nowPlayingId.value;
    void autoMix.value;
    cb();
  });
}

async function restorePlayState(): Promise<void> {
  const s = await getPlayState();
  if (!s) return;
  crossfadeSec.value = s.crossfadeSec ?? 4;
  autoMix.value = s.autoMix ?? true;
  // Something may have started playing while the saved queue was being read; it wins.
  if (!s.order.length || queue.value.order.length) return;
  queue.value = { order: s.order, index: s.index, history: s.history, shuffle: s.shuffle, repeat: s.repeat };
  const id = queueCurrentId(queue.value);
  nowPlayingId.value = id;
  if (id) {
    resumeId = id;
    resumePosition = s.position;
  }
}

// ---------------------------------------------------------------- background analysis (Phase 2)

/**
 * Set true by the host while the render thread is under load (on phones, while Now Playing draws),
 * so background analysis holds off and never fights playback for the main thread. See src/app.ts.
 */
let analysisBusy = false;
export function setAnalysisBusy(on: boolean): void {
  if (analysisBusy === on) return;
  analysisBusy = on;
  if (!on) syncAnalysis(); // resume promptly when the render thread frees up
}

// One runner for the whole library: it analyses the playing track first, then the upcoming queue,
// then everything else, over idle time. "One decode, two results" — the beat grid / sections / drops
// / key land in the analysis store, and the loudness from the same pass is stored on the track and
// applied live as the trim when it's the playing track.
const analysisRunner = new AnalysisRunner({
  getFile: (track) => fileForTrack(track).then((f) => f ?? null),
  isBusy: () => analysisBusy,
  onResult: (track, analysis, loudness) => {
    void putAnalysis(analysis);
    if (nowPlayingId.value === track.id) nowPlayingAnalysis.value = analysis;
    const cur = tracks.value.find((t) => t.id === track.id) ?? track;
    const first = !cur.loudness;
    patchTracks(new Map([[cur.id, { ...traitPatch(cur, analysis, loudness.lufs), ...(first ? { loudness } : {}) }]]));
    if (first && nowPlayingId.value === cur.id) transport?.setGain(measuredGainDb(loudness));
  },
});

function syncAnalysis(): void {
  const q = queue.value;
  analysisRunner.sync({
    tracks: tracks.value,
    playingId: nowPlayingId.value,
    queued: q.order.slice(q.index + 1),
  });
}

// Keep the runner's view of the library and queue current; it (re)starts its loop on each change.
effect(syncAnalysis);

// Re-plan the beat-matched hand-off when the queue, current track or the auto-mix setting changes
// (read synchronously so the effect tracks them; computePending itself is async).
effect(() => {
  void queue.value;
  void nowPlayingId.value;
  void autoMix.value;
  void computePending();
});

// Load the playing track's stored analysis as it changes (a fresh analysis also updates it above).
let analysisForId: string | null = null;
effect(() => {
  const id = nowPlayingId.value;
  if (id === analysisForId) return;
  analysisForId = id;
  nowPlayingAnalysis.value = null;
  if (id)
    void getAnalysis(id).then((a) => {
      if (nowPlayingId.value === id && a) nowPlayingAnalysis.value = a;
    });
});

// Used only by the rescan path and tests that want the current on-disk fingerprint.
export function statsOf(list: Track[]): ScanStat[] {
  return list
    .filter((t) => t.source === 'folder' && t.path)
    .map((t) => ({ path: t.path as string, size: t.size, lastModified: t.lastModified }));
}
