// Remembers which page was chosen for which typed text, and how strongly.
//
// Shape: items = Map(url -> { title, texts: Map(text -> { weight, time }) }). A pick adds 1 to its
// (text, url) weight. Weights halve every HALF_LIFE_DAYS, so habits that stop fade away.
//
// This file has no browser dependencies, so tests can run it directly in Node.

const DAY = 24 * 60 * 60 * 1000;
export const HALF_LIFE_DAYS = 30;
export const MAX_PAIRS = 2000;

export function normalizeText(text) {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

export function decayed(entry, now) {
  return entry.weight * Math.pow(0.5, Math.max(0, now - entry.time) / (HALF_LIFE_DAYS * DAY));
}

// How much a past pick made with the text `learned` says about the currently typed text, from 0
// to 1. Typing "gi" should find what "git" found, and typing "gith" what "gi" found.
export function similarity(typed, learned) {
  if (typed === learned) return 1;
  if (typed.length === 0 || learned.length === 0) return 0;
  if (learned.startsWith(typed)) return 0.35 + 0.65 * (typed.length / learned.length);
  if (typed.startsWith(learned)) return 0.6 * (learned.length / typed.length);
  return 0;
}

export class Learning {
  constructor(data) {
    this.items = new Map();
    if (data) this.load(data);
  }

  load(data) {
    for (const [url, item] of Object.entries(data?.items ?? {})) {
      const texts = new Map();
      for (const [text, pair] of Object.entries(item?.texts ?? {})) {
        const [weight, time] = Array.isArray(pair) ? pair : [];
        if (Number.isFinite(weight) && Number.isFinite(time) && weight > 0) {
          texts.set(normalizeText(text), { weight, time });
        }
      }
      if (texts.size > 0) this.items.set(url, { title: String(item.title ?? ""), texts });
    }
  }

  // Adds another export's data to this one.
  merge(data, now) {
    for (const [url, item] of new Learning(data).items) {
      for (const [text, entry] of item.texts) {
        this.record(text, url, item.title, now, decayed(entry, now));
      }
    }
  }

  toJSON() {
    const items = {};
    for (const [url, item] of this.items) {
      const texts = {};
      for (const [text, { weight, time }] of item.texts) texts[text] = [weight, time];
      items[url] = { title: item.title, texts };
    }
    return { version: 1, items };
  }

  get pairCount() {
    let count = 0;
    for (const item of this.items.values()) count += item.texts.size;
    return count;
  }

  record(text, url, title, now, amount = 1) {
    text = normalizeText(text);
    let item = this.items.get(url);
    if (!item) this.items.set(url, item = { title: "", texts: new Map() });
    if (title) item.title = title;
    const entry = item.texts.get(text);
    item.texts.set(text, { weight: (entry ? decayed(entry, now) : 0) + amount, time: now });
    if (this.pairCount > MAX_PAIRS) this.prune(now);
  }

  forget(url) {
    return this.items.delete(url);
  }

  clear() {
    this.items.clear();
  }

  prune(now) {
    const pairs = [];
    for (const [url, item] of this.items) {
      for (const [text, entry] of item.texts) pairs.push([decayed(entry, now), url, text]);
    }
    pairs.sort((a, b) => a[0] - b[0]);
    // Drop a tenth, so that this doesn't run again on the next pick.
    for (const [, url, text] of pairs.slice(0, pairs.length - Math.floor(MAX_PAIRS * 0.9))) {
      const item = this.items.get(url);
      item.texts.delete(text);
      if (item.texts.size === 0) this.items.delete(url);
    }
  }

  // Returns Map(url -> { score, direct }). `score` is in [0, 1). `direct` is true when the typed
  // text is (the start of) text that led to the page before. Such a page is worth listing even if
  // neither its title nor its URL contains the text.
  scores(typed, now) {
    typed = normalizeText(typed);
    const result = new Map();
    for (const [url, item] of this.items) {
      let total = 0;
      let direct = false;
      for (const [text, entry] of item.texts) {
        // With nothing typed, every pick counts: this ranks the pages chosen most overall.
        const s = typed === "" ? 1 : similarity(typed, text);
        if (s === 0) continue;
        total += s * decayed(entry, now);
        if (typed !== "" && text.startsWith(typed)) direct = true;
      }
      if (total > 0) result.set(url, { score: total / (total + 1), direct });
    }
    return result;
  }
}
