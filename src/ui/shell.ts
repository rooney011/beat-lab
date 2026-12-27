import { type App, onStage } from '../app';
import { MAX_DELAY_MS } from '../analysis/sync';
import { LiveSource } from '../audio/sources';
import { DIMS } from '../config/dims';
import { MOODS } from '../config/moods';
import type { Analysis, AppState, FxFlags, Lineup, MotionPref, Quality } from '../types';
import type { TrackAnalysis } from '../library/types';
import { formatTime } from '../util/math';
import { ListeningOrb } from './listening-orb';
import { renderCard, SHORTCUTS } from './cards';
import { all, attr, byId, h, ICONS, text } from './dom';

const STATUS_WORDS: Record<AppState['status'], string> = {
  ready: 'Ready',
  listening: 'Listening',
  paused: 'Paused',
  'no-signal': 'No signal',
  blocked: 'Mic blocked',
};
const STATUS_CLASS: Partial<Record<AppState['status'], string>> = {
  listening: 'is-listening',
  'no-signal': 'is-nosignal',
  blocked: 'is-blocked',
};

const FX_ITEMS: [keyof FxFlags, string, string][] = [
  ['cuts', 'Panel cuts', 'Splits the stage into comic panels on big hits.'],
  ['plates', 'Plate misregistration', 'Beats knock the inks out of line.'],
  ['lyrics', 'Lyrics', 'Synced caption boxes from LRCLIB or your .lrc file.'],
  ['dancers', 'Ink crew', 'Six 3D characters that dance to the beat and the mood.'],
  ['letters', 'Sound lettering', 'Comic sound words on the biggest hits.'],
  ['stamps', 'Impact stamps', 'Shapes, ink splats and streaks on hits.'],
  ['slices', 'Torn scenery', 'Rips the background into strips on big hits. Static Bloom only.'],
  ['grain', 'Grain', 'Paper texture over the stage.'],
];

const SEGS = {
  motion: [
    ['system', 'System'],
    ['on', 'On'],
    ['off', 'Off'],
  ],
  strict: [
    ['std', 'Standard'],
    ['strict', 'Strict'],
  ],
  quality: [
    ['auto', 'Auto'],
    ['high', 'High'],
    ['low', 'Low'],
  ],
  lineup: [
    ['mix', 'With dancers'],
    ['full', 'Full band'],
  ],
} as const;

/** Binds the static markup in index.html to the app: events in, state out. */
export class Shell {
  private readonly root = byId('app');
  private readonly np = byId('np');
  private readonly hud = byId('hud');
  private readonly plates: HTMLButtonElement[] = [];
  private readonly fxSwitches = new Map<keyof FxFlags, HTMLButtonElement>();
  private readonly segButtons: { group: keyof typeof SEGS; value: string; el: HTMLButtonElement }[] = [];
  private readonly tabOk = LiveSource.tabSupported();
  private dragDepth = 0;
  /** Where focus was before a dialog or Settings opened, so it can go back there. */
  private returnFocus: HTMLElement | null = null;
  private scrubbing = false;
  /** The playing track's analysis, for the energy-curve seek bar + BPM/key/drop chips (null if none). */
  private analysis: TrackAnalysis | null = null;
  private libMounted = false;
  private libLoading: Promise<void> | null = null;
  /** The lazily-loaded library/playback module (null until the library or Settings is first opened). */
  private lib: typeof import('../library/store') | null = null;
  private crossSec = 4;
  /** The chip-sized listening globe, shown in the "Reading mood" chip. */
  private readonly orb = new ListeningOrb(12);
  private orbShowing = false;
  /** The chip's text colour, read when the chips render (not every frame). */
  private orbColor = '#F3EEE3';

  constructor(private readonly app: App) {
    this.build();
    this.bind();
    app.store.subscribe((s, prev) => {
      this.render(s, prev);
      // On phones, hold background analysis off the main thread while Now Playing is drawing.
      this.lib?.setAnalysisBusy(onStage(s) && s.playing && s.layout === 'mobile');
    });
    app.onFrame = (a) => this.frame(a);
    const measure = new ResizeObserver(() => this.measure());
    for (const id of ['app', 'np', 'nav', 'mini']) measure.observe(byId(id));
    this.render(app.state, null);
    setInterval(() => this.updateHud(), 200);
  }

  // ---------------------------------------------------------------- build

  private build(): void {
    const platesEl = byId('plates');
    DIMS.forEach((d, i) => {
      const b = h(
        'button',
        {
          class: 'look',
          type: 'button',
          role: 'radio',
          'aria-checked': 'false',
          'aria-label': d.name,
          onclick: () => this.app.pickDim(i),
        },
        h('span', { class: 'look__dot', 'aria-hidden': 'true' }),
      );
      const dot = b.firstElementChild as HTMLElement;
      dot.style.background = `conic-gradient(${d.sw[0]} 0 33.3%, ${d.sw[1]} 0 66.6%, ${d.sw[2]} 0)`;
      b.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const j = (i + (e.key === 'ArrowRight' ? 1 : 3)) % 4;
          this.app.pickDim(j);
          this.plates[j].focus();
        }
      });
      this.plates.push(b);
      platesEl.append(b);
    });

    const fxList = byId('fxList');
    for (const [key, name, hint] of FX_ITEMS) {
      const sw = h(
        'button',
        { class: 'switch', type: 'button', role: 'switch', 'aria-label': name, onclick: () => this.app.toggleFx(key) },
        h('span', { class: 'switch__t', 'aria-hidden': 'true' }),
      );
      this.fxSwitches.set(key, sw);
      fxList.append(
        h(
          'div',
          { class: 'srow' },
          h('span', {}, h('span', { class: 'sname' }, name), h('span', { class: 'shint' }, hint)),
          sw,
        ),
      );
    }

    for (const host of all<HTMLElement>(document, '[data-segs]')) {
      const group = host.dataset.segs as keyof typeof SEGS;
      for (const [value, label] of SEGS[group]) {
        const b = h(
          'button',
          { type: 'button', 'aria-pressed': 'false', onclick: () => this.pickSeg(group, value) },
          label,
        );
        this.segButtons.push({ group, value, el: b });
        host.append(b);
      }
    }
    byId('keyList').append(...SHORTCUTS.flatMap(([k, v]) => [h('dt', { class: 'mono' }, k), h('dd', {}, v)]));
    byId<HTMLInputElement>('syncRange').max = String(MAX_DELAY_MS);
    if (!this.tabOk) {
      byId('coverTab').classList.add('is-off');
      byId('btnTab').classList.add('is-off');
      text(byId('srcTabNote'), 'Needs Chrome or Edge on a computer.');
    }
  }

  private pickSeg(group: keyof typeof SEGS, value: string): void {
    if (group === 'motion') this.app.setMotion(value as MotionPref);
    else if (group === 'strict') this.app.set({ strict: value === 'strict' });
    else if (group === 'lineup') this.app.set({ lineup: value as Lineup });
    else this.app.setQuality(value as Quality);
  }

  // ---------------------------------------------------------------- events

  private bind(): void {
    const app = this.app;
    const on = (id: string, fn: () => void): void => byId(id).addEventListener('click', fn);
    on('coverFile', () => app.openFilePicker());
    on('coverMic', () => app.pickSource('mic'));
    on('coverTab', () => app.pickSource('tab'));
    on('coverCalm', () => app.toggleCalm());
    on('btnHud', () => app.set({ hud: !app.state.hud }));
    on('btnCover', () => app.set({ screen: 'cover', settings: false, clean: false }));
    on('pageOpen', () => app.openFilePicker());
    on('btnClean', () => app.set({ clean: true }));
    on('btnUnclean', () => app.set({ clean: false }));
    on('btnFull', () => app.fullscreen());
    on('coverLibrary', () => app.openLibrary());
    on('btnOpen', () => app.openFilePicker());
    on('modeVisuals', () => app.setStageMode('visuals'));
    on('modeBand', () => app.setStageMode('band'));
    // Mix changes what is on the stage, so from another page it goes there first.
    on('btnMix', () => {
      if (onStage(app.state)) app.set({ mix: !app.state.mix });
      else app.set({ screen: 'live', settings: false, mix: true });
    });
    on('btnMixClose', () => {
      app.set({ mix: false });
      byId('btnMix').focus();
    });
    on('navNow', () => app.openStage());
    on('navLibrary', () => app.openLibrary());
    on('navLive', () => app.openInput());
    on('navSettings', () => app.openSettings());
    on('btnMic', () => this.toggleLive('mic'));
    on('btnTab', () => this.toggleLive('tab'));
    on('btnStopLive', () => app.stopLive());
    on('miniOpen', () => app.openStage());
    on('miniPlay', () => app.togglePlay());
    on('miniNext', () => this.lib?.nextTrack());
    on('btnPlay', () => app.togglePlay());
    on('btnPrev', () => this.lib?.previousTrack());
    on('btnNext', () => this.lib?.nextTrack());
    on('btnShuffle', () => this.lib?.toggleShuffle());
    on('btnRepeat', () => this.lib?.cycleRepeat());
    on('btnClip', () => app.startClip());
    on('btnClipDrop', () => app.clipTheDrop());
    on('clipAudio', () => app.set({ visualsOnly: !app.state.visualsOnly }));
    on('clipStop', () => app.stopClip());
    const remake = (change: Parameters<App['remakeClip']>[0]): void => {
      this.remaking = true;
      app.remakeClip(change);
      this.remaking = false;
    };
    on('clipTall', () => app.state.clip.aspect !== '9:16' && remake({ aspect: '9:16' }));
    on('clipSquare', () => app.state.clip.aspect !== '1:1' && remake({ aspect: '1:1' }));
    on('clipSound', () => remake({ sound: app.state.visualsOnly }));
    this.bindClipPlayer();
    on('clipShare', () => app.clipShare());
    on('clipSave', () => app.clipSave());
    on('clipDiscard', () => app.discardClip());
    on('btnAuto', () => app.toggleAuto());
    on('btnCalm', () => app.toggleCalm());
    on('btnCrew', () => app.toggleFx('dancers'));
    on('btnLyrics', () => app.toggleFx('lyrics'));
    on('wake', () => app.resumeAudio());
    for (const b of all<HTMLButtonElement>(document, '[data-auto]'))
      b.addEventListener('click', () => app.toggleAuto());
    const sync = byId<HTMLInputElement>('syncRange');
    sync.addEventListener('input', () => app.setSync(Number(sync.value)));
    const cross = byId<HTMLInputElement>('crossRange');
    cross.addEventListener('input', () => this.lib?.setCrossfade(Number(cross.value)));
    for (const b of all<HTMLButtonElement>(document, '[data-sync-auto]'))
      b.addEventListener('click', () => app.toggleSyncAuto());
    byId('autoMix').addEventListener('click', () => this.lib?.setAutoMix(!this.lib.autoMix.value));
    for (const b of all<HTMLButtonElement>(document, '[data-toggle]')) {
      const key = b.dataset.toggle as 'autoHide' | 'shortcuts' | 'lyricsOnline' | 'aiMood' | 'coverColours';
      b.addEventListener('click', () => app.set({ [key]: !app.state[key] }));
    }

    const dose = byId<HTMLInputElement>('dose');
    dose.addEventListener('input', () => app.setDose(Number(dose.value)));
    const scrub = byId<HTMLInputElement>('scrub');
    scrub.addEventListener('pointerdown', () => (this.scrubbing = true));
    window.addEventListener('pointerup', () => (this.scrubbing = false));
    scrub.addEventListener('input', () => app.seek(Number(scrub.value)));

    const fileInput = byId<HTMLInputElement>('file');
    fileInput.addEventListener('change', () => {
      if (fileInput.files?.length) app.takeFiles(fileInput.files);
      fileInput.value = '';
    });

    byId('scrim').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) app.set({ card: null });
    });

    // In fullscreen the bottom tab bar drops its labels, so the stage gets the height back.
    const onFull = (): void => {
      this.root.classList.toggle('is-full', !!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', onFull);
    onFull();

    for (const ev of ['pointermove', 'pointerdown', 'wheel'] as const)
      window.addEventListener(ev, () => app.poke(), { passive: true });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && app.state.card) this.trapFocus(e, byId('card'));
      else if (e.key === 'Tab' && !byId('clip').hidden) this.trapFocus(e, byId('clip'));
      app.onKey(e);
    });
    const root = this.root;
    root.addEventListener('dragenter', (e) => {
      e.preventDefault();
      this.dragDepth++;
      app.set({ dragging: true });
    });
    root.addEventListener('dragleave', () => {
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (!this.dragDepth) app.set({ dragging: false });
    });
    root.addEventListener('dragover', (e) => e.preventDefault());
    root.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dragDepth = 0;
      app.set({ dragging: false });
      const files = e.dataTransfer?.files;
      if (!files?.length) return;
      // On the library page a drop adds the songs; everywhere else it plays.
      if (this.importsDrops(app.state) && this.lib) void this.lib.importFiles(files);
      else app.takeFiles(files);
    });
  }

  /** The Live page's buttons start a source, or stop the one that is running. */
  private toggleLive(kind: 'mic' | 'tab'): void {
    if (this.app.state.source === kind) this.app.stopLive();
    else this.app.pickSource(kind);
  }

  private importsDrops(s: AppState): boolean {
    return s.screen === 'library' && !s.settings;
  }

  // ---------------------------------------------------------------- render

  private render(s: AppState, prev: AppState | null): void {
    const root = this.root;
    const D = DIMS[s.dim];
    const settings = s.settings;
    const cover = s.screen === 'cover' && !settings;
    const library = s.screen === 'library' && !settings;
    const input = s.screen === 'input' && !settings;
    const stage = onStage(s);
    const live = s.source === 'mic' || s.source === 'tab';
    const clipping = s.clip.phase !== 'idle' && s.clip.phase !== 'error';
    root.dataset.layout = s.layout;
    root.classList.toggle('is-cover', cover);
    root.classList.toggle('is-idle', s.idle && !cover);
    root.classList.toggle('is-clean', s.clean && !cover);
    root.classList.toggle('is-calm', s.reduce);
    root.classList.toggle('is-drag', s.dragging);
    root.classList.toggle('is-page', library || input || settings);
    root.classList.toggle('is-input', input);
    root.classList.toggle('is-stage', stage);
    root.classList.toggle('is-live', live);
    root.classList.toggle('is-clipping', clipping);
    root.classList.toggle('has-source', !!s.source);
    text(byId('dropText'), this.importsDrops(s) ? 'DROP TO IMPORT' : 'DROP TO PLAY');

    // Library (full-screen overlay; the Preact app mounts lazily on first open)
    byId('library-root').hidden = !library;
    if (library && !this.libMounted) void this.ensureLibrary();
    this.lib?.setHost({
      play: s.source !== 'file' || !this.app.deckId ? 'off' : s.playing ? 'playing' : 'paused',
      coverColours: s.coverColours,
    });
    this.renderInput(s, input);
    this.renderNav(s, prev);

    // Cover
    const coverEl = byId('cover');
    coverEl.hidden = !cover;
    coverEl.classList.toggle('is-leaving', s.leaving);
    attr(byId('coverCalm'), 'aria-checked', String(s.reduce));

    // Stage mode and status
    const band = s.stageMode === 'band';
    root.classList.toggle('is-band', band);
    attr(byId('modeVisuals'), 'aria-pressed', String(!band));
    attr(byId('modeBand'), 'aria-pressed', String(band));
    const M = s.mood ? MOODS[s.mood] : null;
    // The word only shows when something needs attention; otherwise the chips say it all.
    byId('btnHud').className = 'status ' + (STATUS_CLASS[s.status] ?? '');
    text(byId('statusWord'), STATUS_WORDS[s.status]);
    text(byId('live'), `${STATUS_WORDS[s.status]}. ${D.name}.`);
    attr(byId('btnHud'), 'aria-pressed', String(s.hud));
    attr(
      byId('btnHud'),
      'aria-label',
      `${STATUS_WORDS[s.status]}${M ? `, ${M.label}` : ''}${s.bpm ? `, ${s.bpm} BPM` : ''}. Tuning readout`,
    );
    this.hud.hidden = !s.hud || !stage;
    byId('btnUnclean').hidden = !(s.clean && stage);

    // Now playing
    const meta = s.meta;
    const title = byId('npTitle');
    text(title, s.title || 'No track yet');
    title.title = s.title;
    text(
      byId('npArtist'),
      live
        ? s.playing
          ? `Listening for ${s.timeL}`
          : `Paused at ${s.timeL}`
        : meta.artist || (s.source ? 'Unknown artist' : 'Open a file to start'),
    );
    byId('np').hidden = !(stage || (s.source && s.layout === 'desktop' && !cover) || (input && live));
    byId('art').hidden = live;
    byId('npTile').hidden = !live;
    text(
      byId('npAlbum'),
      meta.album || meta.year
        ? [meta.album, meta.year].filter(Boolean).join(' · ')
        : s.source === 'file'
          ? 'No album tag'
          : ' ',
    );
    attr(byId('art'), 'aria-label', `${s.hasArt ? 'Cover art for' : 'Generated cover for'} ${s.title || 'BEAT LAB'}`);
    if (
      !prev ||
      prev.mood !== s.mood ||
      prev.aiActive !== s.aiActive ||
      prev.bpm !== s.bpm ||
      prev.lyricSrc !== s.lyricSrc ||
      prev.meta !== s.meta ||
      prev.source !== s.source
    )
      this.renderChips(s);
    const btnPlay = byId('btnPlay');
    attr(btnPlay, 'aria-label', s.playing ? 'Pause' : 'Play');
    attr(byId('playIcon'), 'd', s.playing ? ICONS.pause : ICONS.play);
    text(byId('timeL'), s.timeL || '—');
    text(byId('timeR'), s.timeR);
    const isFile = s.source === 'file';
    byId('scrubWrap').hidden = !isFile;
    byId('npMeter').hidden = !live;
    // Live input has nothing to skip or seek: the bar offers Stop, plus Play again if it was paused.
    for (const id of ['btnShuffle', 'btnPrev', 'btnNext', 'btnRepeat']) byId(id).hidden = live;
    btnPlay.hidden = live && s.playing;
    byId('timeL').hidden = byId('timeR').hidden = live;
    byId('btnStopLive').hidden = !live;
    if (isFile) {
      const scrub = byId<HTMLInputElement>('scrub');
      scrub.max = String(s.scrubMax);
      if (!this.scrubbing) scrub.value = String(s.scrub);
      attr(scrub, 'aria-valuetext', `${s.timeL} of ${s.scrubMax} seconds`);
      byId('scrubFill').style.width = Math.round((s.scrub / Math.max(1, s.scrubMax)) * 100) + '%';
      this.drawScrubViz(s);
    }
    // One clip button: at the drop when the song has one, plus a plain record button beside it.
    const drop = isFile && !!this.analysis?.drops.length;
    byId('btnClip').hidden = !s.source;
    byId('btnClip').classList.toggle('is-small', drop);
    byId('btnClipDrop').hidden = !drop;
    attr(byId('clipAudio'), 'aria-checked', String(!s.visualsOnly));
    this.renderClip(s, prev);
    this.updateMediaSession(s, prev);

    // Mix
    const mixOpen = s.mix && stage;
    byId('mix').hidden = !mixOpen;
    root.classList.toggle('is-mix', mixOpen);
    attr(byId('btnMix'), 'aria-expanded', String(mixOpen));
    this.plates.forEach((b, i) => {
      const isOn = i === s.dim;
      b.classList.toggle('is-on', isOn && !s.auto);
      b.classList.toggle('is-now', isOn && s.auto);
      b.classList.toggle('is-queued', i === s.queued);
      attr(b, 'aria-checked', String(isOn));
      b.tabIndex = isOn ? 0 : -1;
    });
    for (const b of [byId('btnAuto'), ...all(document, '[data-auto]')]) attr(b, 'aria-checked', String(s.auto));
    text(byId('lookName'), s.auto ? `Auto: ${D.name}` : D.name);
    attr(byId('btnCalm'), 'aria-checked', String(s.reduce));
    const crew = byId<HTMLButtonElement>('btnCrew');
    // The band is the show in Band mode, so it can't be switched off there.
    crew.disabled = band;
    attr(crew, 'aria-checked', String(band || s.fx.dancers));
    attr(byId('btnLyrics'), 'aria-checked', String(s.fx.lyrics));
    const dose = byId<HTMLInputElement>('dose');
    if (document.activeElement !== dose) dose.value = String(s.dose);
    byId('doseFill').style.width = s.dose + '%';
    text(byId('doseVal'), String(s.dose));
    attr(dose, 'aria-valuetext', s.dose === 0 ? '0 percent, calm' : `${s.dose} percent`);
    const delay = this.app.syncDelay();
    const auto = s.syncMs === null;
    for (const el of all(document, '[data-sync-val]'))
      text(el, `${auto && el.closest('.settings') ? 'Auto · ' : ''}${delay} ms`);
    const sync = byId<HTMLInputElement>('syncRange');
    if (document.activeElement !== sync || auto) sync.value = String(delay);
    sync.style.setProperty('--at', `${(delay / MAX_DELAY_MS) * 100}%`);
    for (const b of all<HTMLButtonElement>(document, '[data-sync-auto]')) {
      if (b.classList.contains('switch')) attr(b, 'aria-checked', String(auto));
      else {
        b.classList.toggle('is-on', auto);
        attr(b, 'aria-pressed', String(auto));
      }
    }

    // Settings
    const page = byId('settings');
    const wasOpen = !page.hidden;
    page.hidden = !settings;
    if (settings && !wasOpen) {
      // Crossfade and auto-mix live with the queue, so the page needs that module.
      void this.loadLib();
      page.scrollTop = 0;
      this.rememberFocus();
      byId('settingsTitle').focus({ preventScroll: true });
    } else if (!settings && wasOpen) this.restoreFocus();
    for (const [key, sw] of this.fxSwitches) attr(sw, 'aria-checked', String(s.fx[key]));
    for (const { group, value, el } of this.segButtons) {
      const cur =
        group === 'motion'
          ? s.motion
          : group === 'strict'
            ? s.strict
              ? 'strict'
              : 'std'
            : group === 'lineup'
              ? s.lineup
              : s.quality;
      attr(el, 'aria-pressed', String(cur === value));
    }
    for (const b of all<HTMLButtonElement>(document, '[data-toggle]'))
      attr(
        b,
        'aria-checked',
        String(s[b.dataset.toggle as 'autoHide' | 'shortcuts' | 'lyricsOnline' | 'aiMood' | 'coverColours']),
      );
    const budget = s.strict ? 1 : 3;
    text(byId('flashText'), `${s.flashes} of ${budget}`);
    text(byId('clampText'), `Safety clamps so far: ${s.clamps}`);
    text(byId('scaleText'), `Render scale ${s.scale.toFixed(2)}×`);

    // Dialog
    const scrim = byId('scrim');
    if (s.card && (!prev || prev.card !== s.card)) {
      if (scrim.hidden) this.rememberFocus();
      renderCard(this.app, s.card, {
        card: byId('card'),
        kick: byId('cardKick'),
        title: byId('cardTitle'),
        body: byId('cardBody'),
        actions: byId('cardActions'),
      });
      scrim.hidden = false;
      requestAnimationFrame(() => byId('cardActions').querySelector('button')?.focus());
    } else if (!s.card && !scrim.hidden) {
      scrim.hidden = true;
      this.restoreFocus();
    }

    // Overlays
    byId('wake').hidden = !s.suspended;
    const toast = byId('toast');
    toast.hidden = !s.toast;
    if (s.toast && s.toast !== prev?.toast) {
      toast.classList.toggle('toast--warn', s.toast.tone === 'warn');
      text(byId('toastKick'), s.toast.tone === 'warn' ? 'WARN' : 'INFO');
      text(byId('toastMsg'), s.toast.msg);
    }
  }

  /** Tell the stage how much of it the bars cover, so the band stands above them and close-ups clear the top one. */
  private measure(): void {
    const H = this.root.clientHeight || 1;
    const nav = byId('nav');
    const share = (top: number): number => Math.max(0, Math.min(0.75, 1 - top / H));
    const tabs = nav.offsetTop > H / 2 ? share(nav.offsetTop) : 0;
    const top = this.np.getBoundingClientRect().top;
    this.app.dockShare = this.np.offsetHeight ? Math.max(tabs, share(top)) : tabs;
    this.root.style.setProperty('--dock', `${Math.round(H * this.app.dockShare)}px`);
    this.app.tabShare = tabs;
    const bar = document.querySelector('.pos-top')?.getBoundingClientRect();
    this.app.topShare = bar?.height ? Math.min(0.3, (bar.bottom + 8) / H) : 0;
    // Messages stand on whichever player is showing.
    const mini = byId('mini');
    const over = mini.offsetHeight ? share(mini.getBoundingClientRect().top) : this.app.dockShare;
    this.root.style.setProperty('--player', `${Math.round(H * over)}px`);
  }

  private rememberFocus(): void {
    const el = document.activeElement;
    this.returnFocus = el instanceof HTMLElement && el !== document.body ? el : null;
  }

  private restoreFocus(): void {
    const el = this.returnFocus;
    this.returnFocus = null;
    if (el && el.isConnected && !el.closest('[hidden]')) el.focus();
  }

  /** Keep Tab inside the open dialog. */
  private trapFocus(e: KeyboardEvent, box: HTMLElement): void {
    const items = all<HTMLElement>(box, 'button, [href], input, [tabindex]:not([tabindex="-1"])').filter(
      (el) => el.offsetParent !== null && !(el as HTMLButtonElement).disabled,
    );
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (!box.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  /** Load the queue and playback module once; the library screen and Settings both need it. */
  private loadLib(): Promise<void> {
    this.libLoading ??= this.connectLib().catch((err: unknown) => {
      this.libLoading = null;
      console.error(err);
    });
    return this.libLoading;
  }

  private async connectLib(): Promise<void> {
    const app = this.app;
    const lib = await import('../library/store');
    this.lib = lib;
    lib.setNotify((msg) => app.toast(msg));
    lib.setTransport({
      play: (file, deck, crossfadeSec, startSec, meta, focus, transition) =>
        app.playTrackFile(file, deck, crossfadeSec, startSec, meta, focus, transition),
      seek: (s) => app.seek(s),
      position: () => app.playbackTime(),
      duration: () => app.playbackDuration(),
      setGain: (db) => app.setPlaybackGain(db),
    });
    app.queueHooks = {
      ended: () => lib.onQueueEnded(),
      external: () => lib.onExternalPlay(),
      started: () => this.useAnalysis(),
      mood: (id, mood, ai) => lib.noteMood(id, mood, ai),
    };
    lib.subscribePlayback(() => this.renderTransport());
    lib.nowPlayingAnalysis.subscribe(() => this.useAnalysis());
    this.renderTransport();
    this.render(app.state, app.state);
  }

  /**
   * Feed the playing song's analysis to the stage script (null until it's analysed), and refresh the
   * energy-curve seek bar and chips. The queue is restored on load, so it can point at a song that is not
   * the one on the stage (an opened file, live input): that analysis must not drive the picture.
   */
  private useAnalysis(): void {
    const lib = this.lib;
    if (!lib) return;
    const mine = this.app.deckId !== null && this.app.deckId === lib.nowPlayingId.value;
    this.analysis = mine ? lib.nowPlayingAnalysis.value : null;
    this.app.setAnalysis(this.analysis);
    this.renderChips(this.app.state);
    this.drawScrubViz(this.app.state);
  }

  /** Code-split the library screen: its Preact + music-metadata chunk loads only on first open. */
  private async ensureLibrary(): Promise<void> {
    if (this.libMounted) return;
    this.libMounted = true;
    try {
      await this.loadLib();
      if (!this.lib) throw new Error('The library module did not load');
      const { mountLibrary } = await import('../library/mount');
      mountLibrary(byId('library-root'));
    } catch (err) {
      this.libMounted = false;
      console.error(err);
    }
  }

  // ---------------------------------------------------------------- live input page

  private renderInput(s: AppState, open: boolean): void {
    byId('input').hidden = !open;
    if (!open) return;
    const rows = [
      ['mic', 'srcMic', 'btnMic', 'srcMicNote', 'Point it at a speaker, or sing.', 'Use mic'],
      ['tab', 'srcTab', 'btnTab', 'srcTabNote', 'Play music in another browser tab and share its sound.', 'Choose tab'],
    ] as const;
    for (const [kind, card, button, note, idle, start] of rows) {
      const on = s.source === kind;
      byId(card).classList.toggle('is-on', on);
      text(byId(button), on ? 'Stop' : s.requesting === kind ? 'Waiting…' : start);
      if (kind === 'tab' && !this.tabOk) continue;
      text(byId(note), on ? `${idle} ${s.playing ? 'Listening now.' : 'Paused.'}` : idle);
    }
  }

  // ---------------------------------------------------------------- navigation + mini player (milestone 1.4)

  private miniCtx: CanvasRenderingContext2D | null = null;

  /** Reflect the current page onto the nav, and show the mini player on small screens away from the stage. */
  private renderNav(s: AppState, prev: AppState | null): void {
    attr(byId('navNow'), 'aria-pressed', String(onStage(s)));
    attr(byId('navLibrary'), 'aria-pressed', String(s.screen === 'library' && !s.settings));
    attr(byId('navLive'), 'aria-pressed', String(s.screen === 'input' && !s.settings));
    attr(byId('navSettings'), 'aria-pressed', String(s.settings));

    // Phones and tablets get the small player on the other pages; desktop keeps the full bar there.
    const mini = byId('mini');
    const listening = s.source === 'mic' || s.source === 'tab';
    const elsewhere = s.settings || s.screen === 'library' || (s.screen === 'input' && !listening);
    const show = !!s.source && s.layout !== 'desktop' && elsewhere;
    mini.hidden = !show;
    if (!show) return;
    text(byId('miniTitle'), s.title || 'No track');
    text(byId('miniArtist'), listening ? `Listening for ${s.timeL}` : s.meta.artist || '');
    byId('miniNext').hidden = listening;
    attr(byId('miniPlay'), 'aria-label', s.playing ? 'Pause' : 'Play');
    attr(byId('miniPlayIcon'), 'd', s.playing ? ICONS.pause : ICONS.play);
    byId('miniFill').style.width = Math.round((s.scrub / Math.max(1, s.scrubMax)) * 100) + '%';
    const coverChanged =
      !prev || prev.meta !== s.meta || prev.title !== s.title || prev.hasArt !== s.hasArt || prev.dim !== s.dim;
    if (coverChanged || prev?.screen !== s.screen) this.blitMiniCover();
  }

  /** Mirror the now-playing cover canvas into the mini player's small canvas (cheap, on change only). */
  private blitMiniCover(): void {
    const dst = byId<HTMLCanvasElement>('miniArt');
    const src = byId<HTMLCanvasElement>('art');
    this.miniCtx ??= dst.getContext('2d');
    if (this.miniCtx && src.width > 0) this.miniCtx.drawImage(src, 0, 0, dst.width, dst.height);
  }

  // ---------------------------------------------------------------- media session (lock screen / media keys)

  private mediaWired = false;

  /** Register the OS transport handlers once; they route to the same actions the on-screen controls use. */
  private wireMediaSession(): void {
    if (this.mediaWired || !('mediaSession' in navigator)) return;
    this.mediaWired = true;
    const app = this.app;
    const ms = navigator.mediaSession;
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null): void => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        /* action unsupported in this browser */
      }
    };
    set('play', () => {
      if (!app.state.playing) app.togglePlay();
    });
    set('pause', () => {
      if (app.state.playing) app.togglePlay();
    });
    set('previoustrack', () => this.lib?.previousTrack());
    set('nexttrack', () => this.lib?.nextTrack());
    set('seekbackward', (d) => app.seekBy(-(d.seekOffset ?? 10)));
    set('seekforward', (d) => app.seekBy(d.seekOffset ?? 10));
    set('seekto', (d) => {
      if (typeof d.seekTime === 'number') app.seek(d.seekTime);
    });
    set('stop', () => {
      if (app.state.playing) app.togglePlay();
    });
  }

  /** The recording screen (the clip itself, what is left of it, its shape and sound), then the finished clip. */
  private renderClip(s: AppState, prev: AppState | null): void {
    const { phase, seconds, progress, aspect, drop, sound } = s.clip;
    const was = prev?.clip.phase ?? 'idle';
    const box = byId('clip');
    const recording = phase === 'countdown' || phase === 'recording';
    box.hidden = !recording && phase !== 'preview';
    if (box.hidden) {
      if (was !== 'idle' && was !== 'error') this.closeClip();
      return;
    }
    const live = s.source !== 'file';
    byId('clipRec').hidden = !recording;
    byId('clipPreview').hidden = recording;
    if (recording) {
      const counting = phase === 'countdown';
      const view = this.app.clipView;
      const holder = byId('clipView');
      if (view && view.parentElement !== holder) {
        holder.querySelector('canvas')?.remove();
        view.setAttribute('role', 'img');
        view.setAttribute('aria-label', 'The clip being recorded');
        holder.prepend(view);
      }
      holder.dataset.shape = aspect === '1:1' ? 'square' : 'tall';
      text(byId('clipTitle'), drop ? 'Clip the drop' : 'Record a clip');
      attr(byId('clipTall'), 'aria-pressed', String(aspect === '9:16'));
      attr(byId('clipSquare'), 'aria-pressed', String(aspect === '1:1'));
      const sw = byId<HTMLButtonElement>('clipSound');
      sw.disabled = live;
      attr(sw, 'aria-checked', String(sound));
      text(byId('clipSoundNote'), live ? 'Live sound is never recorded, so this clip is picture only.' : '');
      byId('clipBadge').classList.toggle('is-on', !counting);
      text(byId('clipBadgeText'), counting ? 'Get ready' : 'Recording');
      const c = 2 * Math.PI * 52;
      const arc = byId('clipArc'); // SVG <circle>; HTMLElement.style covers the stroke-dash props
      arc.style.strokeDasharray = String(c);
      arc.style.strokeDashoffset = String(c * (counting ? 1 : progress));
      const left = Math.max(1, Math.ceil(counting ? progress * 3 : seconds * (1 - progress)));
      text(byId('clipCount'), String(left));
      text(byId('clipHint'), counting ? 'Starting' : `${left === 1 ? 'second' : 'seconds'} left of ${seconds}`);
      text(byId('clipWhy'), drop ? 'The clip starts just before the drop, so it lands in the first few seconds.' : '');
      text(byId('clipStopText'), counting ? 'Cancel' : 'Stop');
      if (was === 'idle' || was === 'error') {
        if (!this.remaking) this.rememberFocus();
        text(byId('clipLive'), `Recording a ${seconds} second clip`);
        if (!box.contains(document.activeElement)) byId('clipStop').focus();
      }
    } else if (was !== 'preview') {
      const video = byId<HTMLVideoElement>('clipVideo');
      if (s.clip.url) video.src = s.clip.url;
      video.muted = !sound;
      byId('clipFrame').dataset.shape = aspect === '1:1' ? 'square' : 'tall';
      byId<HTMLInputElement>('clipSeek').max = String(seconds);
      this.renderClipClock();
      const kind = `${aspect === '1:1' ? 'square' : 'vertical'} ${s.clip.webm ? 'WebM' : 'MP4'}`;
      byId('clipNote').replaceChildren(
        `Your ${seconds}-second clip of `,
        h('b', {}, s.title || 'BEAT LAB'),
        ` is ready. It is a ${kind}, ${s.clip.w} × ${s.clip.h}, ${sound ? 'with sound' : 'without sound'}.`,
        s.clip.webm ? ' Some apps only take MP4.' : '',
      );
      text(byId('clipLive'), 'Your clip is ready');
      byId('clipShare').focus();
    }
  }

  /** The clip is being restarted by one of its own buttons, so focus stays where it is. */
  private remaking = false;
  /** Playing the clip pauses the song under it; leaving starts the song again. */
  private pausedForClip = false;

  private closeClip(): void {
    const video = byId<HTMLVideoElement>('clipVideo');
    video.pause();
    video.removeAttribute('src');
    video.load();
    byId('clipView').querySelector('canvas')?.remove();
    const s = this.app.state;
    if (this.pausedForClip && s.source && !s.playing) this.app.togglePlay();
    this.pausedForClip = false;
    if (!this.remaking) this.restoreFocus();
  }

  private bindClipPlayer(): void {
    const app = this.app;
    const video = byId<HTMLVideoElement>('clipVideo');
    const seek = byId<HTMLInputElement>('clipSeek');
    byId('clipPlay').addEventListener('click', () => {
      if (!video.paused) {
        video.pause();
        return;
      }
      if (app.state.playing && app.state.clip.sound) {
        app.togglePlay();
        this.pausedForClip = true;
      }
      void video.play().catch(() => app.toast("Couldn't play the clip here", 'warn'));
    });
    // Recorded WebM files don't say how long they are, and can't be seeked until the browser has looked.
    video.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(video.duration)) return;
      video.addEventListener('durationchange', () => (video.currentTime = 0), { once: true });
      video.currentTime = 1e7;
    });
    seek.addEventListener('input', () => (video.currentTime = Number(seek.value)));
    for (const ev of ['timeupdate', 'play', 'pause', 'ended', 'seeked'] as const)
      video.addEventListener(ev, () => this.renderClipClock());
  }

  private renderClipClock(): void {
    const video = byId<HTMLVideoElement>('clipVideo');
    const seek = byId<HTMLInputElement>('clipSeek');
    const total = Number(seek.max);
    const at = Math.min(total, video.currentTime);
    seek.value = String(at);
    seek.style.setProperty('--at', `${(at / Math.max(1, total)) * 100}%`);
    const mmss = (sec: number): string => formatTime(sec).replace(/^0/, '');
    text(byId('clipClock'), `${mmss(at)} / ${mmss(total)}`);
    attr(byId('clipPlay'), 'aria-label', video.paused ? 'Play clip' : 'Pause clip');
    attr(byId('clipPlayIcon'), 'd', video.paused ? ICONS.play : ICONS.pause);
  }

  /** Mirror the current track onto the OS media UI: metadata, play/pause state and the scrubber. */
  private updateMediaSession(s: AppState, prev: AppState | null): void {
    if (!('mediaSession' in navigator)) return;
    this.wireMediaSession();
    const ms = navigator.mediaSession;

    // Metadata: refresh when the track, its tags or its cover change.
    if (
      !prev ||
      prev.title !== s.title ||
      prev.meta !== s.meta ||
      prev.source !== s.source ||
      prev.hasArt !== s.hasArt
    ) {
      ms.metadata = s.source
        ? new MediaMetadata({
            title: s.title || 'BEAT LAB',
            artist: s.meta.artist || (s.source === 'file' ? 'Unknown artist' : 'Live input'),
            album: s.meta.album || '',
            artwork: this.coverArtwork(),
          })
        : null;
    }

    if (!prev || prev.playing !== s.playing || prev.source !== s.source)
      ms.playbackState = !s.source ? 'none' : s.playing ? 'playing' : 'paused';

    // The scrubber only applies to files; live input has no seekable position.
    if (!prev || prev.scrub !== s.scrub || prev.scrubMax !== s.scrubMax || prev.source !== s.source) {
      try {
        if (s.source === 'file' && s.scrubMax > 0)
          ms.setPositionState({ duration: s.scrubMax, position: Math.min(s.scrub, s.scrubMax), playbackRate: 1 });
        else ms.setPositionState();
      } catch {
        /* duration not ready yet — try again on the next change */
      }
    }
  }

  /** The now-playing cover canvas as a PNG for the OS media UI (works for generated and real art). */
  private coverArtwork(): MediaImage[] {
    try {
      const cv = byId<HTMLCanvasElement>('art');
      if (cv.width > 0 && cv.height > 0)
        return [{ src: cv.toDataURL('image/png'), sizes: `${cv.width}x${cv.height}`, type: 'image/png' }];
    } catch {
      /* tainted or unsupported — skip artwork */
    }
    return [];
  }

  /** Reflect queue shuffle/repeat/crossfade state onto the transport controls. */
  private renderTransport(): void {
    const lib = this.lib;
    if (!lib) return;
    const q = lib.queue.value;
    this.crossSec = lib.crossfadeSec.value;
    attr(byId('btnShuffle'), 'aria-pressed', String(q.shuffle));
    const repeat = byId('btnRepeat');
    attr(repeat, 'aria-pressed', String(q.repeat !== 'off'));
    attr(repeat, 'data-mode', q.repeat);
    for (const el of all(document, '[data-cross-val]')) text(el, this.crossSec ? `${this.crossSec} s` : 'Off');
    const cross = byId<HTMLInputElement>('crossRange');
    cross.value = String(this.crossSec);
    cross.style.setProperty('--at', `${(this.crossSec / Number(cross.max)) * 100}%`);
    attr(byId('autoMix'), 'aria-checked', String(lib.autoMix.value));
  }

  private renderChips(s: AppState): void {
    // The listening globe shows only while the mood is being read (a source, but no mood yet).
    const reading = !!s.source && !s.mood;
    const chips: [string, string][] = [
      [s.mood ? MOODS[s.mood].label : s.source ? 'Reading mood' : 'No mood yet', s.mood ? 'is-mood' : ''],
    ];
    if (s.mood && s.source) chips.push([`Mood · ${s.aiActive ? 'AI' : 'quick read'}`, s.aiActive ? 'is-ai' : '']);
    if (s.bpm) chips.push([`${s.bpm} BPM`, 'is-bpm']);
    if (s.source === 'file')
      chips.push([s.lyricSrc ? `Lyrics · ${s.lyricSrc}` : 'No lyrics', s.lyricSrc ? 'is-ink' : '']);
    const a = this.analysis;
    if (s.source === 'file' && a) {
      if (a.key) chips.push([`${a.key.tonic} ${a.key.scale === 'minor' ? 'min' : 'maj'} · ${a.key.camelot}`, 'is-ink']);
      if (a.drops.length) chips.push([`Drop ${formatTime(a.drops[0].time)}`, 'is-ink']);
    }
    if (s.meta.mb) chips.push([`${s.meta.fmt} · ${s.meta.mb} MB`, '']);
    const els = chips.map(([label, cls]) => h('span', { class: 'chip-s ' + cls }, label));
    byId('npChips').replaceChildren(...els);
    text(byId('npMood'), s.mood ? MOODS[s.mood].label : s.source ? 'Reading' : '—');
    if (s.mood) els[0].dataset.mood = s.mood;
    byId('npMood').dataset.mood = s.mood ?? '';
    text(byId('npBpm'), s.bpm ? `${s.bpm} BPM` : '– BPM');
    this.orbShowing = reading;
    if (reading) {
      els[0].prepend(this.orb.el);
      this.orbColor = getComputedStyle(els[0]).color || this.orbColor;
    }
  }

  /**
   * Paint the seek bar as the track's energy curve, with section ticks, drop starbursts and a
   * playhead (docs/ROADMAP.md §2.4). Falls back to the plain fill when there's no analysis — the
   * `<input>` on top still handles seeking either way.
   */
  private drawScrubViz(s: AppState): void {
    const wrap = byId('scrubWrap');
    const a = this.analysis;
    const ok = s.source === 'file' && !!a && a.energy.length > 1 && a.beats.length > 1 && s.scrubMax > 0;
    wrap.classList.toggle('has-viz', ok);
    if (!ok || !a) return;
    const canvas = byId<HTMLCanvasElement>('scrubViz');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(8, Math.round(canvas.clientWidth * dpr));
    const H = Math.max(8, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const style = getComputedStyle(this.root);
    const ink = style.getPropertyValue('--ink').trim() || '#17141f';
    const red = style.getPropertyValue('--red').trim() || ink;
    const blue = style.getPropertyValue('--blue').trim() || ink;
    const dur = s.scrubMax;
    // The input's thumb is the playhead, so the picture stops half a thumb short at both ends.
    const pad = 5 * dpr;
    const xOf = (sec: number): number => pad + (Math.max(0, Math.min(dur, sec)) / dur) * (W - 2 * pad);
    ctx.clearRect(0, 0, W, H);

    // The song's energy as a row of bars: solid where it has played.
    const step = 5 * dpr;
    const bars = Math.max(1, Math.floor((W - 2 * pad) / step));
    const px = xOf(s.scrub);
    const top = 9 * dpr;
    ctx.fillStyle = ink;
    let beat = 0;
    for (let i = 0; i < bars; i++) {
      const sec = ((i + 0.5) / bars) * dur;
      while (beat < a.beats.length - 1 && a.beats[beat + 1] <= sec) beat++;
      const e = a.energy[Math.min(beat, a.energy.length - 1)] / 255;
      const bh = Math.max(2 * dpr, e * (H - top));
      const x = pad + ((i + 0.2) / bars) * (W - 2 * pad);
      ctx.globalAlpha = x < px ? 1 : 0.36;
      ctx.fillRect(x, H - bh, step * 0.62, bh);
    }

    // Section starts: a notch along the bottom.
    ctx.globalAlpha = 1;
    ctx.fillStyle = blue;
    for (const sec of a.sections) if (sec.start > 0) ctx.fillRect(xOf(sec.start) - dpr, H - 4 * dpr, 2 * dpr, 4 * dpr);

    // Drops: a small starburst above the bars.
    ctx.strokeStyle = red;
    ctx.lineWidth = 2 * dpr;
    const r = 4 * dpr;
    for (const d of a.drops) {
      const dx = xOf(d.time);
      const dy = 4.5 * dpr;
      for (let k = 0; k < 4; k++) {
        const ang = (k / 4) * Math.PI;
        ctx.beginPath();
        ctx.moveTo(dx - Math.cos(ang) * r, dy - Math.sin(ang) * r);
        ctx.lineTo(dx + Math.cos(ang) * r, dy + Math.sin(ang) * r);
        ctx.stroke();
      }
    }
  }

  /** Per-frame: the cover art bumps on the kick. */
  private frame(a: Analysis): void {
    this.np.style.setProperty('--kick', this.app.state.reduce ? '0' : Math.min(1, a.f.pulse).toFixed(3));
    if (!byId('npMeter').hidden && this.np.offsetParent) this.drawMeter(a.f.db);
    // Drive the chip globe off this same callback — no second animation loop.
    if (this.orbShowing) {
      const s = this.app.state;
      this.orb.draw(performance.now(), s.playing ? a.bars : null, this.orbColor, s.reduce);
    }
  }

  private level = 0;

  /** The live input's level: 26 blocks, the last few red. */
  private drawMeter(db: number): void {
    const canvas = byId<HTMLCanvasElement>('npMeter');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(8, Math.round(canvas.clientWidth * dpr));
    const H = Math.max(8, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    const c = canvas.getContext('2d');
    if (!c) return;
    const to = this.app.state.playing ? Math.max(0, Math.min(1, (db + 60) / 57)) : 0;
    this.level = to > this.level ? to : this.level + (to - this.level) * 0.12;
    const n = 26;
    const on = Math.round(this.level * n);
    c.clearRect(0, 0, W, H);
    for (let i = 0; i < n; i++) {
      c.fillStyle = i < on ? (i >= 22 ? '#FF3B2F' : '#0B0A10') : 'rgba(11, 10, 16, 0.3)';
      c.fillRect((i / n) * W, 0, (W / n) * 0.68, H);
    }
  }

  private updateHud(): void {
    const app = this.app;
    const s = app.state;
    if (!s.hud) return;
    const set = (k: string, v: string): void => {
      const el = this.hud.querySelector<HTMLElement>(`[data-hud="${k}"]`);
      if (el) text(el, v);
    };
    const now = app.director.now;
    const P = app.mood.profile;
    set('I', app.stats.intensity.toFixed(2));
    set('N', now >= 3 ? 'top' : DIMS[now + 1].th.toFixed(2));
    set('B', String(app.stats.beats));
    set('S', String(app.stats.strong));
    set('R', String(app.stats.snares));
    set('F', app.frameMs.toFixed(1) + ' ms');
    set('Q', s.scale.toFixed(2));
    set('L', `${s.flashes} / ${s.strict ? 1 : 3}`);
    set('M', s.mood ? MOODS[s.mood].label : s.source ? 'reading' : '—');
    set('T', s.bpm ? `${s.bpm} BPM` : P?.clockBpm ? `~${P.clockBpm} BPM (clock)` : '—');
    set('A', P?.decided ? `${P.A.toFixed(2)} · punch ${P.punchV.toFixed(2)}` : '—');
    set('V', P?.decided ? `${P.V.toFixed(2)} (${P.tiltDb.toFixed(0)} dB)` : '—');
    const ai = app.aiRead;
    set('aiA', ai ? ai.arousal.toFixed(2) : '—');
    set('aiV', ai ? ai.valence.toFixed(2) : '—');
    set('aiT', ai ? `${Math.round(ai.inferenceMs)} ms` : '—');
    const an = s.source === 'file' ? this.analysis : null;
    set('K', an?.key ? `${an.key.tonic} ${an.key.scale === 'minor' ? 'min' : 'maj'} · ${an.key.camelot}` : '—');
    set('P', an?.drops.length ? formatTime(an.drops[0].time) : '—');
    set('E', s.meta.fmt ? [s.meta.fmt, s.meta.mb && `${s.meta.mb} MB`].filter(Boolean).join(' · ') : '—');
    set('Y', s.lyricSrc || 'none');
    set('D', `${app.syncDelay()} ms${s.syncMs === null ? ' (auto)' : ''}`);
    set('O', app.audio.ctx ? `${Math.round(app.audio.latencyMs())} ms` : '—');
  }
}
