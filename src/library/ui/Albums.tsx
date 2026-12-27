import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { type CoverPalette, extractPalette, pixelsOf } from '../../render/scenes/palette';
import {
  albumKey,
  artistName,
  host,
  nowPlayingId,
  playTrack,
  shufflePlay,
  splitAlbumKey,
  trackAlbumKey,
  tracks,
  view,
} from '../store';
import type { Track } from '../types';
import { count, Cover, Icon, Marked, useCover } from './parts';
import { SongTable } from './SongTable';

export interface Album {
  key: string;
  artist: string;
  album: string;
  tracks: Track[];
  year?: number;
  cover?: Track;
}

export interface Artist {
  name: string;
  albums: Album[];
  songs: number;
}

export function groupAlbums(list: Track[]): Album[] {
  const map = new Map<string, Album>();
  for (const t of list) {
    const key = trackAlbumKey(t);
    let a = map.get(key);
    if (!a) {
      const { artist, album } = splitAlbumKey(key);
      a = { key, artist, album, tracks: [] };
      map.set(key, a);
    }
    a.tracks.push(t);
    if (t.year) a.year = t.year;
    if (!a.cover && t.coverId) a.cover = t;
  }
  const albums = [...map.values()];
  for (const a of albums)
    a.tracks.sort((x, y) => (x.discNo ?? 0) - (y.discNo ?? 0) || (x.trackNo ?? 0) - (y.trackNo ?? 0));
  albums.sort(
    (a, b) => a.artist.localeCompare(b.artist) || (a.year ?? 0) - (b.year ?? 0) || a.album.localeCompare(b.album),
  );
  return albums;
}

export function groupArtists(albums: Album[]): Artist[] {
  const map = new Map<string, Artist>();
  for (const a of albums) {
    const artist = map.get(a.artist) ?? { name: a.artist, albums: [], songs: 0 };
    artist.albums.push(a);
    artist.songs += a.tracks.length;
    map.set(a.artist, artist);
  }
  return [...map.values()].sort((x, y) => x.name.localeCompare(y.name));
}

const face = (a: Album): Track => a.cover ?? a.tracks[0];

/** The album the current song belongs to, so its card can say so. */
function playingAlbum(): string | null {
  if (host.value.play === 'off') return null;
  const t = tracks.value.find((x) => x.id === nowPlayingId.value);
  return t ? trackAlbumKey(t) : null;
}

export function AlbumGrid({ albums, query }: { albums: Album[]; query?: string }): JSX.Element {
  const on = playingAlbum();
  return (
    <div class="lib-grid">
      {albums.map((a) => (
        <button
          key={a.key}
          class={`lib-album${a.key === on ? ' is-now' : ''}`}
          type="button"
          aria-label={`${a.album} by ${a.artist}`}
          onClick={() => (albumKey.value = a.key)}
        >
          <span class="lib-album__art">
            <Cover track={face(a)} />
            {a.key === on && (
              <span class="lib-album__now">
                <Icon name={host.value.play === 'paused' ? 'pause' : 'play'} />
                {host.value.play === 'paused' ? 'Paused' : 'Playing'}
              </span>
            )}
          </span>
          <span class="disp lib-album__title">
            <Marked text={a.album} query={query} />
          </span>
          <span class="lib-album__sub">
            {a.artist} · {count(a.tracks.length, 'song')}
          </span>
        </button>
      ))}
    </div>
  );
}

function openArtist(a: Artist): void {
  if (a.albums.length === 1) albumKey.value = a.albums[0].key;
  else artistName.value = a.name;
}

/** Artists as a gig-poster bill: big names, one after another. */
export function ArtistList({ artists, query }: { artists: Artist[]; query?: string }): JSX.Element {
  return (
    <div class="lib-artists">
      {artists.map((a) => (
        <button key={a.name} class="lib-artist" type="button" onClick={() => openArtist(a)}>
          <Cover track={face(a.albums[0])} />
          <span class="lib-artist__t">
            <span class="disp lib-artist__name">
              <Marked text={a.name} query={query} />
            </span>
            <span class="lib-artist__sub">
              {count(a.albums.length, 'album')} · {count(a.songs, 'song')}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}

export function ArtistPage({ artist }: { artist: Artist }): JSX.Element {
  return (
    <div>
      <div class="lib-bar">
        <button class="btn btn--dark" type="button" onClick={() => (artistName.value = null)}>
          <Icon name="back" />
          Artists
        </button>
        <h3 class="disp lib-h">{artist.name}</h3>
      </div>
      <AlbumGrid albums={artist.albums} />
    </div>
  );
}

/** Three inks from the album's cover, unless the listener turned cover colours off. */
function useInks(track: Track): CoverPalette | null {
  const url = useCover(track.coverId);
  const [inks, setInks] = useState<CoverPalette | null>(null);
  useEffect(() => {
    setInks(null);
    if (!url) return;
    let alive = true;
    const img = new Image();
    img.onload = () => {
      const px = alive ? pixelsOf(img) : null;
      if (px) setInks(extractPalette(px));
    };
    img.src = url;
    return () => {
      alive = false;
    };
  }, [url]);
  return host.value.coverColours ? inks : null;
}

export function AlbumPage({ album }: { album: Album }): JSX.Element {
  const inks = useInks(face(album));
  const ids = useMemo(() => album.tracks.map((t) => t.id), [album]);
  const minutes = Math.round(album.tracks.reduce((s, t) => s + t.duration, 0) / 60);
  // Back goes to the artist or the tab this album was opened from.
  const from = artistName.value ?? view.value[0].toUpperCase() + view.value.slice(1);
  return (
    <div class="lib-albumpage">
      <section
        class="lib-panel"
        style={inks ? { '--a': inks.inks[0], '--b': inks.inks[1], '--c': inks.inks[2] } : undefined}
      >
        <span class="tone lib-panel__tone" aria-hidden="true" />
        <button class="btn btn--dark" type="button" onClick={() => (albumKey.value = null)}>
          <Icon name="back" />
          {from}
        </button>
        <div class="lib-panel__art">
          <Cover track={face(album)} full />
        </div>
        <div class="lib-panel__card">
          <h2 class="disp">{album.album}</h2>
          <p class="lib-panel__artist">{album.artist}</p>
          <p class="lib-panel__facts">
            {[album.year, count(album.tracks.length, 'song'), `${minutes} min`].filter(Boolean).join(' · ')}
          </p>
          <div class="lib-panel__acts">
            <button class="btn cta lib-play-all" type="button" onClick={() => void playTrack(album.tracks[0], ids)}>
              <Icon name="play" />
              Play all
            </button>
            <button class="btn lib-shuffle-all" type="button" onClick={() => void shufflePlay(ids)}>
              <Icon name="shuffle" />
              Shuffle
            </button>
          </div>
        </div>
      </section>
      <section class="lib-albumpage__songs">
        <SongTable list={album.tracks} album />
        {inks && <p class="lib-dim">This page takes its colours from the cover. You can turn that off in Settings.</p>}
      </section>
    </div>
  );
}
