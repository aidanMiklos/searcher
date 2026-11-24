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

// Precomputes what ranking needs, since it runs for every entry on every keystroke.
export function prepare(entry) {
  const shortUrl = displayUrl(entry.url ?? "");
  const title = fold(entry.title ?? "");
  const url = fold(shortUrl);
  const slash = url.indexOf("/");
  entry.shortUrl = shortUrl;
  entry.key = entry.learnKey ?? dedupeKey(entry.url ?? "");
  entry.f = {
    title,
    url,
    host: /^https?:/.test(entry.url ?? "") ? (slash < 0 ? url : url.slice(0, slash)) : "",
    all: title + "\n" + url,
  };
  entry.often = oftenness(entry.visits);
  return entry;
}

const oftenness = (visits) => visits ? Math.min(1, Math.log1p(visits) / Math.log1p(300)) : 0;

function isWordChar(c) {
  if (c === undefined) return false;
  const code = c.charCodeAt(0);
  if (code < 128) {
    return code >= 97 && code <= 122 || code >= 48 && code <= 57 || code >= 65 && code <= 90;
  }
  return /[\p{L}\p{N}]/u.test(c);
}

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
  const { title, url, host, all } = entry.f;
  for (const term of terms) {
    if (!all.includes(term)) return 0;
  }
  let total = 0;
  for (const term of terms) {
    total += Math.max(
      TITLE[position(title, term)] ?? 0,
      host ? (HOST[position(host, term)] ?? 0) : 0,
      URL_[position(url, term)] ?? 0,
    );
  }
  return total / terms.length;
}

// How much a page is visited in general, from 0 to 1.
export function frecency(entry, now) {
  if (!entry.often) return 0;
  const days = Math.max(0, now - (entry.lastVisit ?? 0)) / DAY;
  return entry.often * (0.25 + 0.75 * Math.pow(0.5, days / 21));
}

export const WEIGHT = { text: 1, learned: 3, frecency: 0.6, bookmark: 0.25, tab: 0.15 };

export function score({ text, learned, frecency, bookmarked }, kind) {
  return WEIGHT.text * text + WEIGHT.learned * learned + WEIGHT.frecency * frecency +
    (bookmarked ? WEIGHT.bookmark : 0) +
    (kind === "tab" ? WEIGHT.tab : 0);
}

const ORDER = { tab: 0, bookmark: 1, history: 2 };

// Joins two entries for the same page. An open tab is shown over a bookmark, over history; `also`
// keeps the other one, so that what is known about either counts.
export function join(a, b) {
  const [win, lose] = ORDER[a.kind] < ORDER[b.kind] ? [a, b] : [b, a];
  return {
    ...win,
    title: win.title || lose.title,
    bookmarked: win.kind === "bookmark" || lose.kind === "bookmark" ||
      Boolean(win.bookmarked || lose.bookmarked),
    also: [...(win.also ?? []), ...(lose.also ?? []), lose],
  };
}

// Returns Map(key -> entry), with one entry for each page.
export function merge(entries, into = new Map()) {
  for (const entry of entries) {
    const other = into.get(entry.key);
    into.set(entry.key, other ? join(entry, other) : entry);
  }
  return into;
}

function evaluate(entry, terms, learned, now) {
  let l = learned.size ? learned.get(entry.learnKey ?? entry.url) : undefined;
  let text = match(terms, entry);
  let direct = l?.direct ?? false;
  let score = l?.score ?? 0;
  let f = 0;
  if (entry.also) {
    for (const other of entry.also) {
      text = Math.max(text, match(terms, other));
      l = learned.get(other.learnKey ?? other.url);
      if (l) {
        direct ||= l.direct;
        score = Math.max(score, l.score);
      }
    }
  }
  if (terms.length > 0 && text === 0 && !direct) return null;
  f = frecency(entry, now);
  if (entry.also) for (const other of entry.also) f = Math.max(f, frecency(other, now));
  return {
    entry,
    text,
    learned: score,
    frecency: f,
    bookmarked: entry.kind === "bookmark" || Boolean(entry.bookmarked),
    score: 0,
  };
}

const compare = (a, b) =>
  b.score - a.score || (a.entry.url ?? "").length - (b.entry.url ?? "").length;

// Ranks merged entries against a query.
//  - learned: what Learning.scores() returned.
// With no terms, entries are ranked by use alone.
export function rank(entries, query, learned, now, limit) {
  const terms = fold(query).split(/\s+/).filter((t) => t);
  // Keeps only the best few as it goes, rather than sorting thousands.
  const best = [];
  for (const entry of entries) {
    const result = evaluate(entry, terms, learned, now);
    if (!result) continue;
    result.score = score(result, entry.kind);
    if (best.length === limit && compare(result, best[limit - 1]) >= 0) continue;
    let i = best.length;
    while (i > 0 && compare(result, best[i - 1]) < 0) i--;
    best.splice(i, 0, result);
    if (best.length > limit) best.pop();
  }
  return best;
}

// Whether a result is a safe guess for a plain Enter, ahead of searching the web.
export function isConfident(result) {
  if (!result) return false;
  if (result.learned >= 0.3) return true;
  const known = result.bookmarked || result.entry.kind !== "history" || result.entry.visits >= 3;
  return result.text >= 0.75 && known;
}
