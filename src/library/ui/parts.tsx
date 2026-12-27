import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { MOODS } from '../../config/moods';
import { formatTime } from '../../util/math';
import { getCover } from '../db';
import { markMatches } from '../search';
import { energyLevel } from '../traits';
import type { Track } from '../types';

// ---------------------------------------------------------------- icons

const PATHS = {
  file: 'M6 3h8l4 4v14H6zM14 3v4h4M12 18v-6M9 15l3-3 3 3',
  folder: 'M3 6h7l2 3h9v10H3z',
  back: 'M14 5l-7 7 7 7',
  plus: 'M12 4v16M4 12h16',
  x: 'M5 5l14 14M19 5L5 19',
  bin: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14',
  search: 'M4 10.5a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M15.5 15.5L21 21',
  shuffle: 'M16 4h4v4M20 4l-7 7M16 20h4v-4M20 20l-6-6M4 6h3l10 12h3M4 18h3l3-3',
} as const;
const SOLID = {
  play: 'M7 4l13 8-13 8z',
  pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
  drag: 'M7 5h3v3H7zM14 5h3v3h-3zM7 10.5h3v3H7zM14 10.5h3v3h-3zM7 16h3v3H7zM14 16h3v3h-3z',
} as const;

export function Icon({ name }: { name: keyof typeof PATHS | keyof typeof SOLID }): JSX.Element {
  return (
    <svg class="ic" viewBox="0 0 24 24" aria-hidden="true">
      {name in SOLID ? (
        <path class="solid" d={SOLID[name as keyof typeof SOLID]} />
      ) : (
        <path d={PATHS[name as keyof typeof PATHS]} />
      )}
    </svg>
  );
}

// ---------------------------------------------------------------- cover art

const thumbs = new Map<string, string>();
const fulls = new Map<string, string>();

/** The object URL of a stored cover, or null while it loads and for songs without one. */
export function useCover(id: string | undefined, full = false): string | null {
  const cache = full ? fulls : thumbs;
  const [, seen] = useState('');
  useEffect(() => {
    if (!id || cache.has(id)) return;
    let alive = true;
    void getCover(id).then((c) => {
      if (!c) return;
      if (!cache.has(id)) cache.set(id, URL.createObjectURL(full ? c.full : c.thumb));
      if (alive) seen(id);
    });
    return () => {
      alive = false;
    };
  }, [id, cache, full]);
  return id ? (cache.get(id) ?? null) : null;
}

/** A song's cover, filling its box. Without art it prints a comic cover: a seeded plate, initial and issue number. */
export function Cover({ track, full }: { track: Track; full?: boolean }): JSX.Element {
  const url = useCover(track.coverId, full);
  const seed = coverSeed(track);
  return (
    <span class="lib-cover" aria-hidden="true">
      {url ? (
        <img class="lib-cover__img" src={url} alt="" decoding="async" />
      ) : (
        <span class={`lib-cover__ph lib-cover__ph--v${seed % 5}`}>
          <span class="lib-cover__initial">{(track.album || track.title || '?').slice(0, 1).toUpperCase()}</span>
          <span class="lib-cover__issue mono">#{String((seed % 99) + 1).padStart(2, '0')}</span>
        </span>
      )}
    </span>
  );
}

/** A stable non-negative seed from a track's album and artist, so its generated cover never changes. */
function coverSeed(track: Track): number {
  const s = `${track.album || track.title || ''}${track.albumArtist || track.artist || ''}`;
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// ---------------------------------------------------------------- what a song is like

const GUESS = 'Estimated from the file. Playing the song gives a real reading.';

/** A filled chip is a mood that was heard while the song played; an outlined one is still an estimate. */
export function MoodChip({ track }: { track: Track }): JSX.Element {
  if (!track.mood) return <span class="lib-none">-</span>;
  const name = MOODS[track.mood].label;
  const guess = track.moodBy === 'guess';
  return (
    <span class={`lib-mood${guess ? ' is-guess' : ''}`} data-mood={track.mood} title={guess ? GUESS : undefined}>
      {name[0] + name.slice(1).toLowerCase()}
      {guess && <span class="vh"> (estimate)</span>}
    </span>
  );
}

export function EnergyBars({ energy }: { energy: number | undefined }): JSX.Element {
  if (energy === undefined) return <span class="lib-none">-</span>;
  const n = energyLevel(energy);
  return (
    <span class="lib-energy" role="img" aria-label={`Energy ${n} of 10`}>
      {Array.from({ length: 10 }, (_, i) => (
        <i key={i} class={i < n ? 'is-on' : ''} />
      ))}
    </span>
  );
}

export const clock = (sec: number): string => (sec ? formatTime(sec).replace(/^0/, '') : '-');

export const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Text with the searched words highlighted. */
export function Marked({ text, query }: { text: string; query?: string }): JSX.Element {
  if (!query) return <>{text}</>;
  return <>{markMatches(text, query).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text))}</>;
}

export function Heading({ children }: { children: ComponentChildren }): JSX.Element {
  return <h3 class="disp lib-h">{children}</h3>;
}
