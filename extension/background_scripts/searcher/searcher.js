// The background half of the searcher. pages/searcher.js sends what was typed and shows what comes
// back.

import "../../lib/url_utils.js";
import * as bgUtils from "../bg_utils.js";
import * as commands from "../commands.js";
import * as userSearchEngines from "../user_search_engines.js";
import * as completionSearch from "../completion/search_wrapper.js";
import { Learning, normalizeText } from "./learning.js";
import * as rank from "./rank.js";
import * as groups from "./groups.js";
import * as sources from "./sources.js";

const MAX_RESULTS = 10;
const STORAGE_KEY = "learned";
const ICON_PREFIX = "icon:";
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

// Extensions can't ask Firefox for the icon of a page that isn't open, so keep the ones seen. Each
// is stored by itself: together they are megabytes, too much to write for every new one.
let iconCache = {};
let iconsPromise = null;
const loadIcons = () =>
  iconsPromise ??= (async () => {
    const all = await chrome.storage.local.get(null);
    for (const [key, value] of Object.entries(all)) {
      if (key.startsWith(ICON_PREFIX)) iconCache[key.slice(ICON_PREFIX.length)] ??= value;
    }
    // Up to version 1.1 they were one object.
    if (all.icons) {
      await chrome.storage.local.remove("icons");
      for (const [host, icon] of Object.entries(all.icons)) {
        iconCache[host] ??= icon;
        await chrome.storage.local.set({ [ICON_PREFIX + host]: icon });
      }
    }
  })();

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

async function rememberIcon(tab) {
  const icon = tab.favIconUrl;
  const host = hostOf(tab.url ?? "");
  if (tab.incognito || !host || !icon?.startsWith("data:") || icon.length > MAX_ICON_LENGTH) return;
  await loadIcons();
  if (iconCache[host] === icon) return;
  delete iconCache[host]; // Re-adding moves it to the end; the oldest are dropped first.
  iconCache[host] = icon;
  await chrome.storage.local.set({ [ICON_PREFIX + host]: icon });
  const hosts = Object.keys(iconCache);
  const old = hosts.slice(0, Math.max(0, hosts.length - MAX_ICONS));
  for (const h of old) delete iconCache[h];
  if (old.length > 0) await chrome.storage.local.remove(old.map((h) => ICON_PREFIX + h));
}

// --- Queries -------------------------------------------------------------------------------------

// A leading symbol narrows the search, as in Firefox's address bar.
// ":" also means commands, as in Vim: ":read".
const PREFIXES = { "*": "bookmarks", "%": "tabs", "^": "history", ">": "commands", ":": "commands" };

export function parseQuery(query, completer) {
  const symbol = query.trimStart()[0];
  if (completer === "omni" && PREFIXES[symbol]) {
    return { completer: PREFIXES[symbol], text: query.trimStart().slice(1).trim() };
  }
  // The ":" key already opens commands, and a second ":" is typed out of habit.
  if (completer === "commands" && (symbol === ":" || symbol === ">")) {
    return { completer, text: query.trimStart().slice(1).trim() };
  }
  return { completer, text: query.trim() };
}

// How long to wait for the history to load before answering without it.
const PATIENCE = 40;

const within = (promise, ms) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);

// Everything, with one entry for each page. `partial` is set if history and bookmarks weren't ready.
async function omniEntries(store, tab, wait) {
  const tabs = rank.merge(await sources.tabs(tab.id, tab.incognito));
  const index = wait ? await sources.index() : await within(sources.index(), PATIENCE);
  const entries = [];
  for (const [key, entry] of tabs) {
    const other = index?.get(key);
    entries.push(other ? rank.join(entry, other) : entry);
  }
  for (const [key, entry] of index ?? []) if (!tabs.has(key)) entries.push(entry);
  // Learned pages which have since left history and bookmarks can still be offered.
  for (const [url, item] of store.items) {
    if (url.startsWith("command:")) continue;
    const key = rank.dedupeKey(url);
    if (tabs.has(key) || index?.has(key)) continue;
    entries.push(rank.prepare({ kind: "history", url, title: item.title, visits: 1 }));
  }
  return { entries, partial: !index };
}

async function entriesFor(completer, tab) {
  switch (completer) {
    case "tabs":
      return await sources.tabs(tab.id, tab.incognito);
    case "bookmarks":
      return rank.merge(await sources.bookmarks()).values();
    case "history":
      return rank.merge((await sources.history()).values()).values();
    default:
      return sources.commands();
  }
}

function toRow(result) {
  const e = result.entry;
  const row = {
    kind: e.kind,
    title: e.title || e.shortUrl,
    url: e.url,
    detail: e.kind === "bookmark" && e.folder ? `${e.shortUrl}  ·  ${e.folder}` : e.shortUrl,
    bookmarked: result.bookmarked,
    learned: result.learned > 0,
  };
  if (e.kind === "command") {
    row.command = e.command.name;
    row.detail = e.command.name;
    row.registryEntry = commandRegistryEntry(e.command);
  } else {
    row.icon = e.icon ?? iconCache[hostOf(e.url)];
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

  if (request.group) {
    const group = groups.parse(Settings.get("searcherGroups")).groups.get(request.group);
    if (group) {
      const text = request.query.trim();
      const learned = (await learning()).scores(text, Date.now());
      return { rows: groups.results(group, text, learned, Date.now()) };
    }
  }

  const { completer, text } = parseQuery(request.query, request.completer);
  const store = await learning();
  loadIcons(); // Results don't wait for these.
  const now = Date.now();
  const learned = store.scores(text, now);

  if (completer === "tabs" && text === "") {
    const tabs = await sources.tabs(tab.id, tab.incognito);
    tabs.sort((a, b) => b.recency - a.recency);
    return { rows: tabs.slice(0, 30).map((entry) => toRow({ entry, learned: 0 })) };
  }

  let entries;
  let partial = false;
  if (completer === "omni") ({ entries, partial } = await omniEntries(store, tab, request.wait));
  else entries = await entriesFor(completer, tab);

  const limit = completer === "commands" ? 100 : MAX_RESULTS;
  const results = rank.rank(entries, text, learned, now, limit);
  const rows = results.map(toRow);
  if (completer !== "omni" || text === "") return { rows, partial };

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
  return { rows: rows.slice(0, MAX_RESULTS + 1), partial };
}

// --- Picks ---------------------------------------------------------------------------------------

export async function picked({ query, completer, row, tab }) {
  if (tab.incognito) return;
  let key = null;
  if (row.kind === "command") key = "command:" + row.command;
  else if (["tab", "bookmark", "history", "url"].includes(row.kind)) key = row.url;
  else if (row.kind === "page" && !row.search) key = row.url;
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
  await Promise.all([sources.index(), learning(), loadIcons()]);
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

// Sites where Firefox never runs extensions (extensions.webextensions.restrictedDomains).
const RESTRICTED = /^(addons|accounts|addons\.cdn|content\.cdn|discovery\.addons|support|sync\.services)\.(mozilla\.(org|net)|firefox\.com)$/;

function isRestricted(url) {
  return !/^(https?|file|ftp):/.test(url ?? "") || RESTRICTED.test(hostOf(url));
}

// Whether each tab's page has the content script: true once its top frame says so, false if it
// finished loading without saying so. Firefox's PDF viewer has an ordinary web address but never
// runs extensions, so only this tells it apart in time. A tab missing here is still loading, or
// was loaded before the background page last started.
const hasScript = new Map();

export function scriptReady(tabId) {
  hasScript.set(tabId, true);
}

// What the browser shortcuts open. "keyword" picks a search engine from the options page.
const SHORTCUTS = {
  "open-searcher": { completer: "omni" },
  "open-tabs": { completer: "tabs", selectFirst: true },
  "search-bookmarks": { completer: "bookmarks", selectFirst: true },
  "search-youtube": { completer: "omni", keyword: "y" },
  "search-wikipedia": { completer: "omni", keyword: "w" },
};

// The options of the searcher opened last. A popup or window can't be handed them as it opens,
// so it asks for them once it has loaded.
let pendingOptions = {};

export function popupOptions() {
  const options = pendingOptions;
  pendingOptions = {};
  return options;
}

// Not async: Firefox only opens and focuses the popup if it's asked to directly by the key press
// or click. After an await it refuses, so the popup can't be the fallback for a failed message.
function openIn(tab, options) {
  pendingOptions = options;
  if (isRestricted(tab.url) || hasScript.get(tab.id) === false) {
    openPopup(tab);
  } else {
    chrome.tabs.sendMessage(tab.id, { handler: "openSearcher", options }, { frameId: 0 })
      // Some pages can't be told apart beforehand, e.g. the PDF viewer.
      .catch(() => openWindow(tab));
  }
  warm().catch(() => {});
}

function openPopup(tab) {
  chrome.action.setPopup({ popup: "pages/searcher.html?popup" });
  chrome.action.openPopup({ windowId: tab.windowId })
    .catch(() => openWindow(tab))
    // Otherwise the next click on the button would open the popup instead of the overlay.
    .finally(() => chrome.action.setPopup({ popup: "" }));
}

function openWindow(tab) {
  return chrome.windows.create({
    type: "popup",
    url: `pages/searcher.html?window=${tab.id}`,
    incognito: tab.incognito,
    width: 640,
    height: 600,
  });
}

// The tab which a searcher in a popup or a window of its own acts on.
export async function targetTab(sender) {
  const id = new URL(sender.url).searchParams.get("window");
  if (id !== null && sender.frameId === 0) {
    return await chrome.tabs.get(Number(id)).catch(() => null);
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// Firefox doesn't grant site access to an extension which was installed as a folder.
async function askForSiteAccess() {
  if (await chrome.permissions.contains({ origins: ["<all_urls>"] })) return;
  const { askedForSiteAccess } = await chrome.storage.session.get("askedForSiteAccess");
  if (askedForSiteAccess) return;
  await chrome.storage.session.set({ askedForSiteAccess: true });
  await chrome.tabs.create({ url: chrome.runtime.getURL("pages/setup.html") });
}

// Firefox unloads a background page after 30 idle seconds, and then the next search would have to
// load everything again. Any call to the browser starts those 30 seconds over.
function stayAwake() {
  setInterval(() => chrome.runtime.getPlatformInfo(), 20 * 1000);
}

// Content scripts can't ask which key the user chose. Knowing it lets them open the searcher without
// going through here.
async function shareShortcut() {
  const all = await chrome.commands.getAll();
  const shortcut = all.find((c) => c.name === "open-searcher")?.shortcut ?? "";
  await chrome.storage.session.set({ searcherShortcut: shortcut });
}

export function init() {
  sources.init();
  stayAwake();
  shareShortcut();
  chrome.commands.onChanged?.addListener(shareShortcut);
  warm().catch(() => {});
  askForSiteAccess();
  chrome.action.onClicked.addListener((tab) => openIn(tab, { completer: "omni" }));
  chrome.commands.onCommand.addListener((name, tab) => {
    if (!tab) return;
    if (SHORTCUTS[name]) openIn(tab, SHORTCUTS[name]);
  });
  // A new page forgets what was known. Once it has loaded, its script has had ample time to say
  // it's there: a page still silent then has none.
  chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
    if (frameId === 0) hasScript.delete(tabId);
  });
  chrome.webNavigation.onCompleted.addListener(({ tabId, frameId }) => {
    if (frameId === 0 && !hasScript.has(tabId)) hasScript.set(tabId, false);
  });
  chrome.tabs.onRemoved.addListener((tabId) => hasScript.delete(tabId));
  chrome.tabs.onUpdated.addListener((_id, changes, tab) => {
    if (changes.favIconUrl) rememberIcon(tab);
  });
  chrome.tabs.query({}).then((tabs) => tabs.forEach(rememberIcon));
}

init();
