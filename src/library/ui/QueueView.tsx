import type { JSX, TargetedKeyboardEvent, TargetedPointerEvent } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { EnergyArc } from '../../analysis/order';
import {
  ARC_LIMIT,
  host,
  playQueued,
  queue,
  queueArc,
  queueClear,
  queueMove,
  queueRemove,
  reorderByArc,
  tracks,
} from '../store';
import { energyLevel } from '../traits';
import type { Track } from '../types';
import { clock, count, Cover, Heading, Icon, MoodChip } from './parts';
import { useWindow } from './SongTable';

/** Fixed row height (see `.lib-qrow` in library.css). */
const ROW_H = 62;
/** How many songs the shape chart shows at once, and how many it can label. */
const CHART_MAX = 40;
const CHART_LABELS = 10;

const ARCS: [EnergyArc, string, string, string][] = [
  ['warmup', 'Warm up → peak', 'Rises to the loudest songs, then eases off', 'M2 27C12 26 18 4 30 4S46 20 54 24'],
  ['steady', 'Steady', 'Keeps neighbours close in energy', 'M2 16C16 10 24 22 36 14S50 16 54 14'],
  ['build', 'Build', 'Climbs from the first song to the last', 'M2 26h14v-8h14v-7h14V4h10'],
];

function Orders({ ahead }: { ahead: (Track | undefined)[] }): JSX.Element {
  const ready = ahead.filter((t) => t?.energy !== undefined).length;
  const reason =
    ahead.length < 2
      ? 'Add at least two more songs to arrange them.'
      : ready < 2
        ? `Still listening to these songs: ${ready} of ${ahead.length} ready.`
        : ahead.length > ARC_LIMIT
          ? `Arranges the next ${ARC_LIMIT} songs.`
          : '';
  return (
    <section class="lib-orders">
      <Heading>Order by mood and energy</Heading>
      <div class="lib-arcs" role="group" aria-label="Order the queue by mood and energy">
        {ARCS.map(([arc, name, about, path]) => (
          <button
            key={arc}
            class="lib-arc"
            type="button"
            aria-pressed={queueArc.value === arc}
            disabled={ready < 2}
            onClick={() => void reorderByArc(arc)}
          >
            <svg viewBox="0 0 56 30" aria-hidden="true">
              <path d={path} />
            </svg>
            <span>
              <b>{name}</b>
              <small>{about}</small>
            </span>
          </button>
        ))}
      </div>
      {reason && <p class="lib-dim">{reason}</p>}
    </section>
  );
}

/** Every song's energy as a bar in its mood's colour, so the order's rise and fall is visible at a glance. */
function Shape({ list, index }: { list: Track[]; index: number }): JSX.Element {
  const from = Math.max(0, Math.min(Math.max(0, index - 3), list.length - CHART_MAX));
  const part = list.slice(from, from + CHART_MAX);
  const labels = part.length <= CHART_LABELS;
  const levels = part.map((t) => (t.energy === undefined ? null : energyLevel(t.energy)));
  const known = levels.filter((n): n is number => n !== null);
  const label = known.length
    ? `Energy by song, out of 10: ${levels.map((n) => n ?? 'unknown').join(', ')}`
    : 'Energy is not known yet';
  return (
    <section class={`lib-shape${labels ? ' has-labels' : ''}`}>
      <h4>{part.length < list.length ? `The next ${part.length} songs` : 'The shape of this queue'}</h4>
      <div class="lib-shape__bars" role="img" aria-label={label}>
        {part.map((t, i) => (
          <span key={t.id} class={`lib-shape__bar${from + i === index ? ' is-now' : ''}`}>
            {labels && <span class="mono">{t.bpm || '-'}</span>}
            <i
              data-mood={t.mood}
              class={levels[i] === null ? 'is-unknown' : ''}
              style={{ height: `${levels[i] === null ? 12 : (levels[i] as number) * 10}%` }}
            />
            {labels && <Cover track={t} />}
          </span>
        ))}
      </div>
    </section>
  );
}

interface Drag {
  id: string;
  from: number;
  to: number;
  dy: number;
}

/** A row's place in the stored queue, which may still hold songs that have left the library. */
const slot = (t: Track | undefined): number => (t ? queue.value.order.indexOf(t.id) : -1);

function QueueList({ list, index }: { list: Track[]; index: number }): JSX.Element {
  const ref = useRef<HTMLOListElement>(null);
  const { start, end, scroller } = useWindow(ref, ROW_H, list.length);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [said, say] = useState('');
  const move = useRef<{ y0: number; y: number; raf: number } | null>(null);
  const refocus = useRef<string | null>(null);

  // A row moved with the keyboard keeps the focus, wherever it went.
  useEffect(() => {
    const id = refocus.current;
    refocus.current = null;
    if (id) ref.current?.querySelector<HTMLElement>(`[data-drag="${CSS.escape(id)}"]`)?.focus();
  }, [list]);
  useEffect(() => () => cancelAnimationFrame(move.current?.raf ?? 0), []);

  const dropAt = (from: number, dy: number): number =>
    Math.max(0, Math.min(list.length - 1, from + Math.round(dy / ROW_H)));

  const lift = (e: TargetedPointerEvent<HTMLButtonElement>, id: string, from: number): void => {
    if (e.button !== 0 || !scroller) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const m = { y0: e.clientY + scroller.scrollTop, y: e.clientY, raf: 0 };
    move.current = m;
    // Follow the pointer every frame, scrolling when it is held near an edge.
    const follow = (): void => {
      const box = scroller.getBoundingClientRect();
      if (m.y < box.top + 60) scroller.scrollTop -= 9;
      else if (m.y > box.bottom - 130) scroller.scrollTop += 9;
      const dy = m.y + scroller.scrollTop - m.y0;
      setDrag({ id, from, to: dropAt(from, dy), dy });
      m.raf = requestAnimationFrame(follow);
    };
    follow();
  };
  const drop = (keep: boolean): void => {
    cancelAnimationFrame(move.current?.raf ?? 0);
    move.current = null;
    if (keep && drag) queueMove(slot(list[drag.from]), slot(list[drag.to]));
    setDrag(null);
  };
  const nudge = (e: TargetedKeyboardEvent<HTMLButtonElement>, t: Track, at: number): void => {
    const to = at + (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0);
    if (to === at) return;
    e.preventDefault();
    if (to < 0 || to >= list.length) return;
    refocus.current = t.id;
    queueMove(slot(t), slot(list[to]));
    say(`${t.title}, ${to + 1} of ${list.length}`);
  };
  /** While a row is held, the ones it has passed step out of its way. */
  const shift = (i: number): number => {
    if (!drag) return 0;
    if (i === drag.from) return drag.dy;
    if (i > drag.from && i <= drag.to) return -ROW_H;
    if (i < drag.from && i >= drag.to) return ROW_H;
    return 0;
  };

  const rows = list.map((t, i) => [t, i] as const).filter(([, i]) => (i >= start && i < end) || i === drag?.from);
  const on = host.value.play;
  return (
    <>
      <ol ref={ref} class={`lib-queue${drag ? ' is-dragging' : ''}`} style={{ height: `${list.length * ROW_H}px` }}>
        {rows.map(([t, i]) => (
          <li
            key={t.id}
            class={`lib-row lib-qrow${i === index ? ' is-now' : ''}${i === drag?.from ? ' is-held' : ''}`}
            aria-setsize={list.length}
            aria-posinset={i + 1}
            style={{ top: `${i * ROW_H}px`, transform: `translateY(${shift(i)}px)` }}
          >
            <button
              class="lib-act lib-drag"
              type="button"
              data-drag={t.id}
              aria-label={`Move ${t.title}. Use the up and down arrow keys`}
              onPointerDown={(e) => lift(e, t.id, i)}
              onPointerMove={(e) => {
                if (move.current) move.current.y = e.clientY;
              }}
              onPointerUp={() => drop(true)}
              onPointerCancel={() => drop(false)}
              onKeyDown={(e) => nudge(e, t, i)}
            >
              <Icon name="drag" />
            </button>
            <Cover track={t} />
            <span class="lib-row__main">
              <button class="lib-row__title" type="button" onClick={() => void playQueued(slot(t))}>
                {t.title}
              </button>
              <span class="lib-row__sub">
                {t.artist}
                {i === index &&
                  (on === 'playing' ? ' · playing now' : on === 'paused' ? ' · paused' : ' · where you left off')}
                {t.bpm ? <span class="lib-row__bpm"> · {t.bpm} BPM</span> : null}
              </span>
            </span>
            <MoodChip track={t} />
            <span class="c-bpm mono">{t.bpm ? `${t.bpm} BPM` : '-'}</span>
            <span class="c-time mono">{clock(t.duration)}</span>
            {i === index ? (
              <span class="lib-act" />
            ) : (
              <button
                class="lib-act"
                type="button"
                aria-label={`Remove ${t.title} from the queue`}
                onClick={() => queueRemove(slot(t))}
              >
                <Icon name="x" />
              </button>
            )}
          </li>
        ))}
      </ol>
      <p class="vh" role="status">
        {said}
      </p>
    </>
  );
}

export function QueueView(): JSX.Element {
  const q = queue.value;
  const all = new Map(tracks.value.map((t) => [t.id, t]));
  const list = q.order.map((id) => all.get(id)).filter((t): t is Track => !!t);
  if (!list.length)
    return (
      <div class="lib-blank">
        <Heading>Nothing in the queue</Heading>
        <p>Play a song and the rest of its list lines up here, or add songs one by one with the + button.</p>
      </div>
    );
  const index = list.findIndex((t) => t.id === q.order[q.index]);
  const minutes = Math.round(list.reduce((s, t) => s + t.duration, 0) / 60);
  return (
    <div class="lib-queuepage">
      <div class="lib-queuepage__side">
        <Orders ahead={q.order.slice(q.index + 1).map((id) => all.get(id))} />
        <Shape list={list} index={index} />
      </div>
      <section class="lib-queuepage__list">
        <div class="lib-bar">
          <Heading>
            {count(list.length, 'song')}, {minutes} min
          </Heading>
          <button class="btn btn--quiet" type="button" onClick={() => queueClear()} disabled={list.length < 2}>
            <Icon name="bin" />
            Clear queue
          </button>
        </div>
        <QueueList list={list} index={index} />
      </section>
    </div>
  );
}
