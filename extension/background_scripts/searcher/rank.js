// Decides how well an entry (a tab, bookmark, history page or command) matches the typed text, and
// combines that with how it is used. No browser dependencies.

const DAY = 24 * 60 * 60 * 1000;

export function fold(s) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

// "https://www.github.com/a/" => "github.com/a"
export function displayUrl(url) {
  let s = url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  try {
    s = decodeURI(s);
  } catch {
    // Leave malformed escapes as they are.
  }
  return s;
}

// Two URLs with the same key are shown as one result.
export function dedupeKey(url) {
  return url.replace(/^https?:\/\/(www\.)?/, "").replace(/#$/, "").replace(/\/$/, "");
}

// Precomputes what match() needs, since it runs for every entry on every keystroke.
export function prepare(entry) {
  const shortUrl = displayUrl(entry.url ?? "");
  const url = fold(shortUrl);
  const slash = url.indexOf("/");
  entry.shortUrl = shortUrl;
  entry.f = {
    title: fold(entry.title ?? ""),
    url,
    host: /^https?:/.test(entry.url ?? "") ? (slash < 0 ? url : url.slice(0, slash)) : "",
  };
  return entry;
}

const isWordChar = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

// Returns "start" if needle is at the start, "word" at a word's start, "inside", or null.
function position(haystack, needle) {
  let i = haystack.indexOf(needle);
  if (i < 0) return null;
  if (i === 0) return "start";
  for (; i >= 0; i = haystack.indexOf(needle, i + 1)) {
    if (!isWordChar(haystack[i - 1]) || !isWordChar(needle[0])) return "word";
  }
  return "inside";
}

const HOST = { start: 1, word: 0.8, inside: 0.4 };
const TITLE = { start: 0.9, word: 0.8, inside: 0.4 };
const URL_ = { start: 1, word: 0.5, inside: 0.25 };

// Returns 0 unless every term matches somewhere; otherwise a score up to 1.
export function match(terms, entry) {
  if (terms.length === 0) return 0;
  const { title, url, host } = entry.f;
  let total = 0;
  for (const term of terms) {
    const best = Math.max(
      TITLE[position(title, term)] ?? 0,
      host ? (HOST[position(host, term)] ?? 0) : 0,
      URL_[position(url, term)] ?? 0,
    );
    if (best === 0) return 0;
    total += best;
  }
  return total / terms.length;
}

// How much a page is visited in general, from 0 to 1.
export function frecency(entry, now) {
  if (!entry.visits) return 0;
  const often = Math.min(1, Math.log1p(entry.visits) / Math.log1p(300));
  const days = Math.max(0, now - (entry.lastVisit ?? 0)) / DAY;
  const recent = 0.25 + 0.75 * Math.pow(0.5, days / 21);
  return often * recent;
}

export const WEIGHT = { text: 1, learned: 3, frecency: 0.6, bookmark: 0.25, tab: 0.15 };

export function score({ text, learned, frecency, kind, bookmarked }) {
  return WEIGHT.text * text + WEIGHT.learned * learned + WEIGHT.frecency * frecency +
    (kind === "bookmark" || bookmarked ? WEIGHT.bookmark : 0) +
    (kind === "tab" ? WEIGHT.tab : 0);
}

// Ranks prepared entries against a query.
//  - learned: what Learning.scores() returned.
// With no terms, entries are ranked by use alone.
export function rank(entries, query, learned, now, limit) {
  const terms = fold(query).split(/\s+/).filter((t) => t);
  const byKey = new Map();
  for (const entry of entries) {
    const l = learned.get(entry.learnKey ?? entry.url);
    const text = match(terms, entry);
    if (terms.length > 0 && text === 0 && !l?.direct) continue;
    const result = {
      entry,
      text,
      learned: l?.score ?? 0,
      frecency: frecency(entry, now),
      bookmarked: entry.kind === "bookmark",
    };
    const key = entry.kind === "command" ? entry.learnKey : dedupeKey(entry.url);
    const other = byKey.get(key);
    if (!other) {
      byKey.set(key, result);
      continue;
    }
    // The same page from two sources. An open tab beats a bookmark beats history; the result
    // keeps the best of what is known about each.
    const order = { tab: 0, bookmark: 1, history: 2 };
    const [win, lose] = order[entry.kind] < order[other.entry.kind]
      ? [result, other]
      : [other, result];
    byKey.set(key, {
      entry: win.entry,
      text: Math.max(win.text, lose.text),
      learned: Math.max(win.learned, lose.learned),
      frecency: Math.max(win.frecency, lose.frecency),
      bookmarked: win.bookmarked || lose.bookmarked,
      title: win.entry.title || lose.entry.title,
    });
  }
  const results = [...byKey.values()];
  for (const r of results) r.score = score({ ...r, kind: r.entry.kind });
  results.sort((a, b) =>
    b.score - a.score || (a.entry.url ?? "").length - (b.entry.url ?? "").length
  );
  return results.slice(0, limit);
}

// Whether a result is a safe guess for a plain Enter, ahead of searching the web.
export function isConfident(result) {
  if (!result) return false;
  if (result.learned >= 0.3) return true;
  const known = result.bookmarked || result.entry.kind !== "history" || result.entry.visits >= 3;
  return result.text >= 0.75 && known;
}
