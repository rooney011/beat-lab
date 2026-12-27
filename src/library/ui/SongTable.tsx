import type { JSX, RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { host, nowPlayingId, playTrack, queueAdd, removeTrack } from '../store';
import type { Track } from '../types';
import { clock, Cover, EnergyBars, Icon, Marked, MoodChip } from './parts';

/** Fixed row height (see `.lib-row` in library.css); the window maths depends on it. */
const ROW_H = 58;

/** Which rows of a long list are near the viewport, so 10k songs scroll smoothly. */
export function useWindow(
  ref: RefObject<HTMLElement | null>,
  rowH: number,
  length: number,
): { start: number; end: number; scroller: HTMLElement | null } {
  const [win, setWin] = useState({ start: 0, end: 40 });
  useEffect(() => {
    const el = ref.current;
    const scroller = el?.closest<HTMLElement>('.library-root');
    if (!el || !scroller) return;
    const update = (): void => {
      const above = Math.max(0, scroller.getBoundingClientRect().top - el.getBoundingClientRect().top);
      const start = Math.max(0, Math.floor(above / rowH) - 8);
      const end = start + Math.ceil(scroller.clientHeight / rowH) + 16;
      setWin((w) => (w.start === start && w.end === end ? w : { start, end }));
    };
    update();
    scroller.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      scroller.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [ref, rowH, length]);
  const start = Math.min(win.start, Math.max(0, length - 1));
  return {
    start,
    end: Math.min(length, Math.max(win.end, start + 1)),
    scroller: ref.current?.closest<HTMLElement>('.library-root') ?? null,
  };
}

interface TableProps {
  list: Track[];
  /** On an album's own page: numbered rows, no cover or album column. */
  album?: boolean;
  /** Highlight these words. */
  query?: string;
  /** Rows offer Remove instead of Add to queue. */
  removing?: boolean;
}

const COLUMNS = [
  ['song', 'Song'],
  ['album', 'Album'],
  ['mood', 'Mood'],
  ['bpm', 'BPM'],
  ['key', 'Key'],
  ['energy', 'Energy'],
  ['time', 'Time'],
] as const;

export function SongTable({ list, album, query, removing }: TableProps): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const { start, end } = useWindow(ref, ROW_H, list.length);
  const ids = list.map((t) => t.id);
  const playing = host.value.play === 'off' ? null : nowPlayingId.value;
  return (
    <div
      class={`lib-table${album ? ' lib-table--album' : ''}`}
      role="table"
      aria-label="Songs"
      aria-rowcount={list.length + 1}
    >
      <div class="lib-thead" role="row">
        {album && (
          <span role="columnheader" class="c-num">
            #
          </span>
        )}
        {COLUMNS.filter(([k]) => !album || k !== 'album').map(([k, label]) => (
          <span key={k} role="columnheader" class={`c-${k}`}>
            {label}
          </span>
        ))}
        <span role="columnheader" class="c-act">
          <span class="vh">{removing ? 'Remove' : 'Add to queue'}</span>
        </span>
      </div>
      <div ref={ref} role="rowgroup" class="lib-list" style={{ height: `${list.length * ROW_H}px` }}>
        <div style={{ transform: `translateY(${start * ROW_H}px)` }}>
          {list.slice(start, end).map((t, k) => (
            <div
              key={t.id}
              class={`lib-row${t.id === playing ? ' is-now' : ''}`}
              role="row"
              aria-rowindex={start + k + 2}
            >
              {album && (
                <span role="cell" class="c-num mono">
                  {t.id === playing ? <Icon name="play" /> : start + k + 1}
                </span>
              )}
              <span role="rowheader" class="c-song">
                {!album && <Cover track={t} />}
                <span class="lib-row__main">
                  <button class="lib-row__title" type="button" onClick={() => void playTrack(t, ids)}>
                    <Marked text={t.title} query={query} />
                  </button>
                  <span class="lib-row__sub">
                    <Marked text={t.artist} query={query} />
                    {t.bpm ? <span class="lib-row__bpm"> · {t.bpm} BPM</span> : null}
                  </span>
                </span>
              </span>
              {!album && (
                <span role="cell" class="c-album">
                  <Marked text={t.album} query={query} />
                </span>
              )}
              <span role="cell" class="c-mood">
                <MoodChip track={t} />
              </span>
              <span role="cell" class="c-bpm mono">
                {t.bpm || '–'}
              </span>
              <span role="cell" class="c-key mono">
                {t.key ?? '–'}
              </span>
              <span role="cell" class="c-energy">
                <EnergyBars energy={t.energy} />
              </span>
              <span role="cell" class="c-time mono">
                {clock(t.duration)}
              </span>
              <span role="cell" class="c-act">
                {removing ? (
                  <button
                    class="lib-act"
                    type="button"
                    aria-label={`Remove ${t.title}`}
                    onClick={() => void removeTrack(t)}
                  >
                    <Icon name="bin" />
                  </button>
                ) : (
                  <button
                    class="lib-act"
                    type="button"
                    aria-label={`Add ${t.title} to queue`}
                    onClick={() => queueAdd(t)}
                  >
                    <Icon name="plus" />
                  </button>
                )}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
