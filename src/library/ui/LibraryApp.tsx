import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { matches } from '../search';
import {
  albumKey,
  artistName,
  cancelScan,
  folderPickerSupported,
  folders,
  importFiles,
  initLibrary,
  linkFolder,
  loaded,
  query,
  reconnectFolder,
  results,
  scan,
  storage,
  tracks,
  view,
  type LibraryView,
} from '../store';
import {
  type Album,
  AlbumGrid,
  AlbumPage,
  type Artist,
  ArtistList,
  ArtistPage,
  groupAlbums,
  groupArtists,
} from './Albums';
import { count, Heading, Icon } from './parts';
import { QueueView } from './QueueView';
import { SongTable } from './SongTable';

/** Each tab, and who from the crew stands in its banner (artwork size included, so nothing jumps on load). */
const VIEWS: [LibraryView, string, 'pip' | 'kiko' | 'tape'][] = [
  ['albums', 'Albums', 'pip'],
  ['artists', 'Artists', 'kiko'],
  ['songs', 'Songs', 'tape'],
  ['queue', 'Queue', 'kiko'],
  ['search', 'Search', 'tape'],
];
const ART = { pip: [677, 675], kiko: [482, 733], tape: [593, 741] } as const;

type SongSort = 'added' | 'played' | 'title' | 'artist';
const SORTS: [SongSort, string][] = [
  ['added', 'Recently added'],
  ['played', 'Recently played'],
  ['title', 'Title'],
  ['artist', 'Artist'],
];

function sizeText(bytes: number): string {
  const mb = bytes / 1048576;
  return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

// ---------------------------------------------------------------- banner

function ImportButtons({ big }: { big?: boolean }): JSX.Element {
  return (
    <div class={`lib-acts${big ? ' is-big' : ''}`}>
      <label class="btn cta lib-import">
        <Icon name="file" />
        Import songs
        <input
          class="vh"
          type="file"
          accept="audio/*"
          multiple
          onChange={(e) => {
            const el = e.currentTarget;
            if (el.files?.length) void importFiles(el.files);
            el.value = '';
          }}
        />
      </label>
      {folderPickerSupported && (
        <button class="btn" type="button" onClick={() => void linkFolder()}>
          <Icon name="folder" />
          Link a folder
        </button>
      )}
    </div>
  );
}

function openTab(v: LibraryView): void {
  view.value = v;
  albumKey.value = null;
  artistName.value = null;
  if (v === 'search') setTimeout(() => document.getElementById('lib-search')?.focus(), 0);
}

function Banner({ empty }: { empty: boolean }): JSX.Element {
  const est = storage.value;
  const who = VIEWS.find(([v]) => v === view.value)?.[2] ?? 'pip';
  const [w, h] = ART[who];
  return (
    <>
      <header class="banner banner--pink">
        <span class="tone banner__tone" aria-hidden="true" />
        {!empty && (
          <img
            key={who}
            class={`bob banner__crew banner__crew--${who}`}
            src={`/art/${who}.webp`}
            width={w}
            height={h}
            alt=""
          />
        )}
        <div class="banner__row">
          <h2 class="disp banner__title">Library</h2>
          {!empty && <ImportButtons />}
        </div>
        <p class="banner__note">
          {count(tracks.value.length, 'song')}
          {est && !empty ? ` · ${sizeText(est.usage)} on this device` : ''}
        </p>
      </header>
      <div class="lib-tabs" role="tablist" aria-label="Library views">
        {VIEWS.map(([v, label]) => (
          <button
            key={v}
            class="lib-tab"
            type="button"
            role="tab"
            aria-selected={view.value === v}
            onClick={() => openTab(v)}
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );
}

/** Import progress, linked folders and the one iPhone caveat: only there when they have something to say. */
function Notices(): JSX.Element | null {
  const s = scan.value;
  const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  if (!s && !folders.value.length && !iOS) return null;
  return (
    <div class="lib-notices">
      {s && (
        <div class="lib-scan" role="status">
          <span>
            {s.label} {s.done}
            {s.total ? ` of ${s.total}` : ''}…
          </span>
          <button class="btn btn--quiet" type="button" onClick={() => cancelScan()}>
            Cancel
          </button>
        </div>
      )}
      {folders.value.map((f) => (
        <button key={f.id} class="btn btn--quiet" type="button" onClick={() => void reconnectFolder(f.id)}>
          <Icon name="folder" />
          Check “{f.name}” for new songs
        </button>
      ))}
      {iOS && <p class="lib-dim">On iPhone, add BEAT LAB to your Home Screen so Safari keeps your imported songs.</p>}
    </div>
  );
}

// ---------------------------------------------------------------- views

function Songs(): JSX.Element {
  const [sort, setSort] = useState<SongSort>('added');
  const [removing, setRemoving] = useState(false);
  const all = tracks.value;
  const list = useMemo(() => {
    const copy = [...all];
    if (sort === 'added') copy.sort((a, b) => b.addedAt - a.addedAt);
    else if (sort === 'played') copy.sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0));
    else if (sort === 'title') copy.sort((a, b) => a.title.localeCompare(b.title));
    else copy.sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
    return copy;
  }, [all, sort]);
  return (
    <div>
      <div class="lib-sort" role="group" aria-label="Sort songs">
        <span class="lib-dim">Sort by</span>
        {SORTS.map(([s, label]) => (
          <button key={s} class="lib-pill" type="button" aria-pressed={sort === s} onClick={() => setSort(s)}>
            {label}
          </button>
        ))}
        <button
          class="lib-pill lib-pill--end"
          type="button"
          aria-pressed={removing}
          onClick={() => setRemoving(!removing)}
        >
          {removing ? 'Done' : 'Remove songs'}
        </button>
      </div>
      <SongTable list={list} removing={removing} />
    </div>
  );
}

function Search({ albums, artists }: { albums: Album[]; artists: Artist[] }): JSX.Element {
  const q = query.value.trim();
  const songs = q ? results.value : [];
  const inAlbums = q ? albums.filter((a) => matches(`${a.album} ${a.artist}`, q)) : [];
  const inArtists = q ? artists.filter((a) => matches(a.name, q)) : [];
  const total = songs.length + inAlbums.length + inArtists.length;
  return (
    <div class="lib-find">
      <label class="lib-search">
        <Icon name="search" />
        <span class="vh">Search the library</span>
        <input
          id="lib-search"
          class="disp"
          type="search"
          placeholder="Song, artist or album"
          autocomplete="off"
          value={query.value}
          onInput={(e) => (query.value = e.currentTarget.value)}
        />
        {q && (
          <span class="mono lib-search__n" role="status">
            {total === 1 ? '1 match' : `${total} matches`}
          </span>
        )}
      </label>
      {q && !total && <p class="lib-dim">Nothing matches “{q}”. Try fewer letters.</p>}
      {songs.length > 0 && (
        <section>
          <Heading>Songs</Heading>
          <SongTable list={songs} query={q} />
        </section>
      )}
      {inAlbums.length > 0 && (
        <section>
          <Heading>Albums</Heading>
          <AlbumGrid albums={inAlbums} query={q} />
        </section>
      )}
      {inArtists.length > 0 && (
        <section>
          <Heading>Artists</Heading>
          <ArtistList artists={inArtists} query={q} />
        </section>
      )}
    </div>
  );
}

function Empty(): JSX.Element {
  return (
    <div class="lib-empty">
      <div class="lib-empty__art" aria-hidden="true">
        <img src="/art/burst-pink.svg" alt="" />
        <img class="bob" src="/art/pip.webp" width={677} height={675} alt="" />
      </div>
      <section>
        <h3 class="disp">Give the crew something to play</h3>
        <p>
          {folderPickerSupported
            ? 'Import songs to keep them in this browser, or link a folder and check it for new songs whenever you like.'
            : 'Import songs to keep them in this browser.'}
        </p>
        <ImportButtons big />
        <p class="lib-dim">
          Works with MP3, M4A, AAC, FLAC, OGG, Opus and WAV. You can also drop files anywhere here. Your songs stay on
          this device.
        </p>
      </section>
    </div>
  );
}

export function LibraryApp(): JSX.Element {
  useEffect(() => {
    void initLibrary();
  }, []);
  const all = tracks.value;
  const albums = useMemo(() => groupAlbums(all), [all]);
  const artists = useMemo(() => groupArtists(albums), [albums]);
  const current = view.value;
  const album = albumKey.value ? albums.find((a) => a.key === albumKey.value) : undefined;
  const artist = artistName.value ? artists.find((a) => a.name === artistName.value) : undefined;
  const empty = loaded.value && !all.length;

  // Every page starts at its top.
  useEffect(() => {
    document.getElementById('library-root')?.scrollTo(0, 0);
  }, [current, albumKey.value, artistName.value]);

  return (
    <div class={`lib${album ? ' is-album' : ''}`} data-testid="library">
      {!album && <Banner empty={empty} />}
      <Notices />
      <div class="lib-main" role={album ? undefined : 'tabpanel'} aria-label={album ? undefined : current}>
        {album ? (
          <AlbumPage key={album.key} album={album} />
        ) : empty ? (
          <Empty />
        ) : artist ? (
          <ArtistPage artist={artist} />
        ) : current === 'albums' ? (
          <AlbumGrid albums={albums} />
        ) : current === 'artists' ? (
          <ArtistList artists={artists} />
        ) : current === 'songs' ? (
          <Songs />
        ) : current === 'queue' ? (
          <QueueView />
        ) : (
          <Search albums={albums} artists={artists} />
        )}
      </div>
    </div>
  );
}
