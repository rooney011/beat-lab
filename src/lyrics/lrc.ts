export interface LyricWord {
  w: string;
  /** Word start in seconds, when the file gives one (enhanced LRC). */
  t: number | null;
}

export interface LyricLine {
  t: number;
  /** Line end: the next line's start, capped at 6.5 s. Set by `finishLines`. */
  end: number;
  text: string;
  words: LyricWord[];
}

const TIME_TAG = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
const WORD_TAG = /<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>([^<]*)/g;

const toSeconds = (min: string, sec: string): number => Number(min) * 60 + Number(sec.replace(':', '.'));

/**
 * Parse LRC text: one or more [mm:ss.xx] tags per line, an optional [offset:±ms] tag,
 * and optional enhanced-LRC word tags <mm:ss.xx>. Returns lines sorted by time.
 */
export function parseLRC(text: string): LyricLine[] {
  const out: LyricLine[] = [];
  let offset = 0;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    const om = line.match(/^\[offset:\s*([+-]?\d+)\s*\]/i);
    if (om) {
      offset = Number(om[1]) / 1000;
      continue;
    }
    const times: number[] = [];
    let last = 0;
    TIME_TAG.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = TIME_TAG.exec(line)) !== null && m.index === last) {
      times.push(toSeconds(m[1], m[2]));
      last = TIME_TAG.lastIndex;
    }
    if (!times.length) continue;
    const body = line.slice(last).trim();
    const words: LyricWord[] = [];
    let timed = false;
    WORD_TAG.lastIndex = 0;
    let wm: RegExpExecArray | null;
    while ((wm = WORD_TAG.exec(body)) !== null) {
      timed = true;
      const tt = toSeconds(wm[1], wm[2]);
      wm[3]
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .forEach((w, j) => words.push({ w, t: j === 0 ? tt - offset : null }));
    }
    const plain = timed
      ? body
          .replace(/<[^>]*>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : body;
    if (!timed) for (const w of plain.split(/\s+/).filter(Boolean)) words.push({ w, t: null });
    for (const tt of times) out.push({ t: tt - offset, end: 0, text: plain, words: words.map((x) => ({ ...x })) });
  }
  out.sort((a, b) => a.t - b.t);
  return finishLines(out);
}

/** Give every line an end time: the next line's start, capped at 6.5 s. */
export function finishLines(lines: LyricLine[]): LyricLine[] {
  for (let i = 0; i < lines.length; i++) {
    const next = i + 1 < lines.length ? lines[i + 1].t : lines[i].t + 5;
    lines[i].end = Math.min(next, lines[i].t + 6.5);
  }
  return lines;
}

/** Roughly how many syllables a word takes to sing: vowel groups, or letters in scripts without them. */
export function syllables(word: string): number {
  const w = word.normalize('NFD').toLowerCase();
  if (/[a-z]/.test(w)) {
    const core = w.replace(/[^a-z]/g, '').replace(/([^aeiouyl])e[sd]?$/, '$1');
    return Math.max(1, (core.match(/[aeiouy]+/g) ?? []).length);
  }
  if (/[а-яё]/.test(w)) return Math.max(1, (w.match(/[аеёиоуыэюя]/g) ?? []).length);
  // Other scripts: about one per letter, less the ones a virama joins to the next.
  const letters = (w.match(/\p{L}/gu) ?? []).length;
  const joined = (w.match(/[\u094d\u09cd\u0a4d\u0acd\u0b4d\u0bcd\u0c4d\u0ccd\u0d4d]/g) ?? []).length;
  return Math.max(1, letters - joined);
}

/** The singing pace a sheet suggests, in seconds a syllable, from how long its lines have. */
export function songPace(lines: LyricLine[]): number {
  const each = lines
    .filter((l) => l.words.length)
    .map((l) => ((l.end - l.t) * 0.65) / l.words.reduce((n, w) => n + syllables(w.w), 0))
    .sort((a, b) => a - b);
  return Math.max(0.12, Math.min(0.45, each[each.length >> 1] ?? 0.25));
}

/**
 * When each word of a line lights up. Known times are kept and the gaps between them filled evenly; the
 * rest follow at `pace` seconds a syllable, sped up if the line would not fit before the next one.
 */
export function wordTimes(line: LyricLine, pace: number): number[] {
  const { words } = line;
  const syl = words.map((w) => syllables(w.w));
  const out = words.map((w) => w.t ?? NaN);
  if (out.length && Number.isNaN(out[0])) out[0] = line.t;
  const total = syl.reduce((a, b) => a + b, 0);
  const step = words.some((w) => w.t !== null)
    ? pace
    : Math.min(pace, (Math.max(0.3, line.end - line.t) * 0.9) / total);
  for (let i = 1; i < out.length; i++) {
    if (!Number.isNaN(out[i])) continue;
    let next = i;
    while (next < out.length && Number.isNaN(out[next])) next++;
    const from = i - 1;
    out[i] = next < out.length ? out[from] + (out[next] - out[from]) / (next - from) : out[from] + syl[from] * step;
  }
  for (let i = 1; i < out.length; i++) if (out[i] < out[i - 1]) out[i] = out[i - 1];
  return out;
}
