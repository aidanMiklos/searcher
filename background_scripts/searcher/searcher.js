// The background half of the searcher. pages/searcher.js sends what was typed and shows what comes
// back.

import "../../lib/url_utils.js";
import * as bgUtils from "../bg_utils.js";
import * as commands from "../commands.js";
import * as userSearchEngines from "../user_search_engines.js";
import * as completionSearch from "../completion/search_wrapper.js";
import { Learning, normalizeText } from "./learning.js";
import * as rank from "./rank.js";
import * as sources from "./sources.js";

const MAX_RESULTS = 10;
const STORAGE_KEY = "learned";
const ICONS_KEY = "icons";
const MAX_ICONS = 400;
const MAX_ICON_LENGTH = 12000;

// --- Learned picks -------------------------------------------------------------------------------

let learningPromise = null;
const learning = () =>
  learningPromise ??= chrome.storage.local.get(STORAGE_KEY)
    .then((r) => new Learning(r[STORAGE_KEY]));

const saveLearning = async () =>
  chrome.storage.local.set({ [STORAGE_KEY]: (await learning()).toJSON() });

// The options page writes to storage directly (import, clear); read it again when it does.
chrome.runtime.onMessage.addListener((request, sender) => {
  if (request?.handler === "learnedChanged" && sender.url?.startsWith(chrome.runtime.getURL(""))) {
    learningPromise = null;
  }
});

// --- Site icons ----------------------------------------------------------------------------------

// Extensions can't ask Firefox for the icon of a page that isn't open, so keep the ones seen.
let iconsPromise = null;
const icons = () =>
  iconsPromise ??= chrome.storage.local.get(ICONS_KEY).then((r) => r[ICONS_KEY] ?? {});

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

let iconSaveTimer = null;
async function rememberIcon(tab) {
  const icon = tab.favIconUrl;
  const host = hostOf(tab.url ?? "");
  if (tab.incognito || !host || !icon?.startsWith("data:") || icon.length > MAX_ICON_LENGTH) return;
  const cache = await icons();
  if (cache[host] === icon) return;
  delete cache[host]; // Re-adding moves it to the end; the oldest are dropped first.
  cache[host] = icon;
  const hosts = Object.keys(cache);
  for (const old of hosts.slice(0, Math.max(0, hosts.length - MAX_ICONS))) delete cache[old];
  clearTimeout(iconSaveTimer);
  iconSaveTimer = setTimeout(() => chrome.storage.local.set({ [ICONS_KEY]: cache }), 1000);
}

// --- Queries -------------------------------------------------------------------------------------

// A leading symbol narrows the search, as in Firefox's address bar.
const PREFIXES = { "*": "bookmarks", "%": "tabs", "^": "history", ">": "commands" };

export function parseQuery(query, completer) {
  const symbol = query.trimStart()[0];
  if (completer === "omni" && PREFIXES[symbol]) {
    return { completer: PREFIXES[symbol], text: query.trimStart().slice(1).trim() };
  }
  return { completer, text: query.trim() };
}

async function entriesFor(completer, tab) {
  const incognito = tab.incognito;
  switch (completer) {
    case "tabs":
      return await sources.tabs(tab.id, incognito);
    case "bookmarks":
      return await sources.bookmarks();
    case "history":
      return [...(await sources.history()).values()];
    case "commands":
      return sources.commands();
    default: {
      const [tabs, bookmarks, history] = await Promise.all([
        sources.tabs(tab.id, incognito),
        sources.bookmarks(),
        sources.history(),
      ]);
      return [...tabs, ...bookmarks, ...history.values()];
    }
  }
}

// Learned pages which have since left history and bookmarks can still be offered.
function learnedEntries(store, entries) {
  const known = new Set(entries.map((e) => e.url));
  return [...store.items]
    .filter(([url]) => !url.startsWith("command:") && !known.has(url))
    .map(([url, item]) => rank.prepare({ kind: "history", url, title: item.title, visits: 1 }));
}

function toRow(result, iconCache) {
  const e = result.entry;
  const row = {
    kind: e.kind,
    title: result.title || e.title || e.shortUrl,
    url: e.url,
    detail: e.kind === "bookmark" && e.folder ? `${e.shortUrl}  ·  ${e.folder}` : e.shortUrl,
    bookmarked: result.bookmarked,
    learned: result.learned > 0,
    score: result.score,
  };
  if (e.kind === "command") {
    row.command = e.command.name;
    row.detail = e.command.name;
    row.registryEntry = commandRegistryEntry(e.command);
  } else {
    row.icon = e.icon?.startsWith("data:") ? e.icon : iconCache[hostOf(e.url)];
    row.tabId = e.tabId;
  }
  return row;
}

function commandRegistryEntry(command) {
  return new commands.RegistryEntry({
    keySequence: [],
    command: command.name,
    noRepeat: command.noRepeat,
    repeatLimit: command.repeatLimit,
    background: command.background,
    topFrame: command.topFrame,
    options: {},
  });
}

// "w turing" with a search engine called "w".
async function engineRows(engine, text) {
  const makeRow = (title) => ({
    kind: "engine",
    title,
    detail: engine.description,
    url: UrlUtils.createSearchUrl(title, engine.url),
  });
  const rows = [makeRow(text)];
  if (text) {
    const suggestions = await completionSearch.complete(engine.url, text.split(/\s+/));
    for (const s of suggestions) {
      if (s !== text) rows.push({ ...makeRow(s), insertText: s });
    }
  }
  return rows.slice(0, MAX_RESULTS);
}

export async function query(request) {
  const { tab } = request;
  completionSearch.cancel();
  if (request.keyword) {
    userSearchEngines.set(Settings.get("searchEngines"));
    const engine = Object.hasOwn(userSearchEngines.keywordToEngine, request.keyword)
      ? userSearchEngines.keywordToEngine[request.keyword]
      : null;
    if (engine) return { rows: await engineRows(engine, request.query.trim()) };
  }

  const { completer, text } = parseQuery(request.query, request.completer);
  const [store, iconCache] = await Promise.all([learning(), icons()]);
  const now = Date.now();
  const learned = store.scores(text, now);
  let entries = await entriesFor(completer, tab);
  if (completer === "omni") entries = entries.concat(learnedEntries(store, entries));

  if (text === "" && completer === "tabs") {
    entries.sort((a, b) => b.recency - a.recency);
    return { rows: entries.slice(0, 30).map((entry) => toRow({ entry, learned: 0 }, iconCache)) };
  }

  const limit = completer === "commands" ? 100 : MAX_RESULTS;
  const results = rank.rank(entries, text, learned, now, limit);
  const rows = results.map((r) => toRow(r, iconCache));
  if (completer !== "omni" || text === "") return { rows };

  // Offer the typed text itself, as an address or as a web search.
  const search = { kind: "search", title: text, detail: "Search the web", query: text };
  if (await UrlUtils.isUrl(text)) {
    const url = await UrlUtils.convertToUrl(text);
    const same = rows.findIndex((r) => r.url && rank.dedupeKey(r.url) === rank.dedupeKey(url));
    if (same >= 0) rows.unshift(...rows.splice(same, 1));
    else rows.unshift({ kind: "url", title: text, detail: "Open this address", url });
    rows.push(search);
  } else {
    rows.splice(rank.isConfident(results[0]) ? 1 : 0, 0, search);
  }
  return { rows: rows.slice(0, MAX_RESULTS + 1) };
}

// --- Picks ---------------------------------------------------------------------------------------

export async function picked({ query, completer, row, tab }) {
  if (tab.incognito) return;
  let key = null;
  if (row.kind === "command") key = "command:" + row.command;
  else if (["tab", "bookmark", "history", "url"].includes(row.kind)) key = row.url;
  if (!key) return;
  const { text } = parseQuery(query, completer);
  const store = await learning();
  store.record(normalizeText(text), key, row.kind === "url" ? "" : row.title, Date.now());
  await saveLearning();
}

// Forgets a page: what was learned about it and, for a history result, its history.
export async function forget({ row }) {
  (await learning()).forget(row.command ? "command:" + row.command : row.url);
  await saveLearning();
  if (row.kind === "history" && row.url) await chrome.history.deleteUrl({ url: row.url });
}

export async function warm() {
  await Promise.all([sources.history(), sources.bookmarks(), learning(), icons()]);
}

// --- First run -----------------------------------------------------------------------------------

// The optional local/ folder (not in git) can hold settings and learned picks to start from.
export async function seedOnFirstRun() {
  const { seeded } = await chrome.storage.local.get("seeded");
  if (seeded) return;
  const read = (name) =>
    fetch(chrome.runtime.getURL("local/" + name)).then((r) => r.json()).catch(() => null);
  const [settings, picks] = await Promise.all([read("settings.json"), read("learned.json")]);
  if (settings) await chrome.storage.sync.set(settings);
  if (picks) {
    (await learning()).merge(picks, Date.now());
    await saveLearning();
  }
  await chrome.storage.local.set({ seeded: true });
}

// --- Opening the searcher ------------------------------------------------------------------------

async function openIn(tab, options) {
  warm().catch(() => {});
  try {
    await chrome.tabs.sendMessage(tab.id, { handler: "openSearcher", options }, { frameId: 0 });
  } catch {
    // Extensions can't run in this page (about:, addons.mozilla.org, ...). Use a popup instead.
    await openPopup(tab);
  }
}

async function openPopup(tab) {
  await chrome.action.setPopup({ popup: "pages/searcher.html?popup" });
  try {
    await chrome.action.openPopup({ windowId: tab.windowId });
  } finally {
    // Without this, the next click on the button would open the popup instead of the overlay.
    await chrome.action.setPopup({ popup: "" });
  }
}

export function init() {
  sources.init();
  chrome.action.onClicked.addListener((tab) => openIn(tab, { completer: "omni" }));
  chrome.commands.onCommand.addListener(async (name, tab) => {
    if (!tab) [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (name === "open-searcher") openIn(tab, { completer: "omni" });
    else if (name === "open-tabs") openIn(tab, { completer: "tabs", selectFirst: true });
  });
  chrome.tabs.onUpdated.addListener((_id, changes, tab) => {
    if (changes.favIconUrl) rememberIcon(tab);
  });
  chrome.tabs.query({}).then((tabs) => tabs.forEach(rememberIcon));
}

init();
