import type { Track } from './types';

// Unicode combining diacritical marks (U+0300–U+036F), left after NFD decomposition.
const COMBINING = new RegExp('[\\u0300-\\u036f]', 'g');

/** Lowercase and strip diacritics so "Beyoncé" and "beyonce" match. */
export function normalize(s: string): string {
  return String(s ?? '')
    .normalize('NFD')
    .replace(COMBINING, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Does every word of the query appear in `text`? An empty query matches nothing. */
export function matches(text: string, query: string): boolean {
  const n = normalize(query);
  if (!n) return false;
  const hay = normalize(text);
  return n.split(' ').every((term) => hay.includes(term));
}

/** Split `text` into matched and unmatched pieces, ignoring case and accents, for highlighting. */
export function markMatches(text: string, query: string): { text: string; hit: boolean }[] {
  const terms = normalize(query).split(' ').filter(Boolean);
  const chars = Array.from(text);
  // Fold each character on its own, remembering which original character every folded one came from.
  let folded = '';
  const from: number[] = [];
  chars.forEach((ch, i) => {
    const f = ch.normalize('NFD').replace(COMBINING, '').toLowerCase();
    folded += f;
    for (let k = 0; k < f.length; k++) from.push(i);
  });
  const hit = new Array<boolean>(chars.length).fill(false);
  for (const term of terms)
    for (let at = folded.indexOf(term); at >= 0; at = folded.indexOf(term, at + term.length))
      for (let k = at; k < at + term.length; k++) hit[from[k]] = true;
  const out: { text: string; hit: boolean }[] = [];
  chars.forEach((ch, i) => {
    const last = out[out.length - 1];
    if (last && last.hit === hit[i]) last.text += ch;
    else out.push({ text: ch, hit: hit[i] });
  });
  return out;
}

/** The normalised text a track is searched against. */
export function haystack(t: Track): string {
  return normalize(`${t.title} ${t.artist} ${t.album} ${t.albumArtist}`);
}

/** Every whitespace-separated term in the query must appear somewhere in the track. */
export function searchTracks(tracks: Track[], query: string): Track[] {
  const n = normalize(query);
  if (!n) return tracks;
  const terms = n.split(' ');
  return tracks.filter((t) => {
    const hay = haystack(t);
    return terms.every((term) => hay.includes(term));
  });
}
