// Loads and caches what can be searched: tabs, bookmarks, history and commands.

import * as rank from "./rank.js";
import * as allCommands from "../all_commands.js";
import * as bgUtils from "../bg_utils.js";

const MAX_HISTORY = 25000;

// Each loader runs once and is then kept up to date by browser events.
let historyPromise = null;
let bookmarksPromise = null;

const isSearchable = (url) => /^(https?|file|ftp):/.test(url);

function historyEntry({ url, title, visitCount, lastVisitTime }) {
  return rank.prepare({
    kind: "history",
    url,
    title: title ?? "",
    visits: visitCount ?? 1,
    lastVisit: lastVisitTime ?? 0,
  });
}

async function loadHistory() {
  const items = await chrome.history.search({ text: "", startTime: 0, maxResults: MAX_HISTORY });
  const map = new Map();
  for (const item of items) {
    if (isSearchable(item.url)) map.set(item.url, historyEntry(item));
  }
  return map;
}

async function loadBookmarks() {
  const list = [];
  const walk = (node, path) => {
    if (node.url) {
      if (isSearchable(node.url) || node.url.startsWith("javascript:")) {
        list.push(rank.prepare({
          kind: "bookmark",
          url: node.url,
          title: node.title ?? "",
          folder: path.join(" / "),
        }));
      }
      return;
    }
    // The top two levels are the root and Firefox's own folders (Toolbar, Menu, ...).
    const next = node.title && node.depth > 1 ? [...path, node.title] : path;
    for (const child of node.children ?? []) walk({ ...child, depth: node.depth + 1 }, next);
  };
  for (const root of await chrome.bookmarks.getTree()) walk({ ...root, depth: 0 }, []);
  return list;
}

export const history = () => historyPromise ??= loadHistory().catch((e) => {
  historyPromise = null;
  throw e;
});

export const bookmarks = () => bookmarksPromise ??= loadBookmarks().catch((e) => {
  bookmarksPromise = null;
  throw e;
});

// Bookmarks and history as one list, with one entry for each page: Map(key -> entry).
let indexPromise = null;
export const index = () =>
  indexPromise ??= Promise.all([bookmarks(), history()])
    .then(([b, h]) => rank.merge([...b, ...h.values()]))
    .catch((e) => {
      indexPromise = null;
      throw e;
    });

// Asking for tabs is slow when there are many, since each comes with its icon.
let tabsPromise = null;
const allTabs = () =>
  tabsPromise ??= chrome.tabs.query({}).then((list) =>
    list.filter((t) => t.url).map((t) =>
      rank.prepare({
        kind: "tab",
        url: t.url,
        title: t.title ?? "",
        tabId: t.id,
        incognito: t.incognito,
        icon: t.favIconUrl?.startsWith("data:") ? t.favIconUrl : undefined,
      })
    )
  ).catch((e) => {
    tabsPromise = null;
    throw e;
  });

export async function tabs(currentTabId, incognito) {
  const [list] = await Promise.all([allTabs(), bgUtils.tabRecency.init()]);
  // Private tabs are listed only in private windows, and the other way around.
  return list
    .filter((t) => t.tabId !== currentTabId && t.incognito === incognito)
    .map((t) => ({ ...t, recency: bgUtils.tabRecency.recencyScore(t.tabId) }));
}

let commandEntries = null;
export function commands() {
  return commandEntries ??= allCommands.list.map((c) =>
    rank.prepare({
      kind: "command",
      url: "",
      title: c.desc,
      command: c,
      learnKey: "command:" + c.name,
    })
  );
}

// Puts a changed history entry in the index, without building it again.
async function updateIndex(entry) {
  if (!indexPromise) return;
  const map = await indexPromise;
  const old = map.get(entry.key);
  if (!old) {
    map.set(entry.key, entry);
  } else if (old.url === entry.url && old.kind === "history") {
    map.set(entry.key, old.also ? { ...entry, also: old.also } : entry);
  } else {
    const also = (old.also ?? []).filter((e) => e.url !== entry.url || e.kind !== "history");
    map.set(entry.key, rank.join({ ...old, also }, entry));
  }
}

export function init() {
  for (const event of ["onCreated", "onRemoved", "onChanged", "onMoved"]) {
    chrome.bookmarks[event].addListener(() => {
      bookmarksPromise = null;
      indexPromise = null;
    });
  }
  const forgetTabs = () => {
    tabsPromise = null;
  };
  for (const event of ["onCreated", "onRemoved", "onReplaced"]) {
    chrome.tabs[event].addListener(forgetTabs);
  }
  chrome.tabs.onUpdated.addListener(forgetTabs, { properties: ["url", "title", "favIconUrl"] });

  chrome.history.onVisited.addListener(async (item) => {
    if (!historyPromise || !isSearchable(item.url)) return;
    const map = await historyPromise;
    const old = map.get(item.url);
    const entry = historyEntry({
      ...item,
      title: item.title || old?.title,
      visitCount: Math.max(item.visitCount ?? 0, (old?.visits ?? 0) + 1),
      lastVisitTime: item.lastVisitTime ?? Date.now(),
    });
    map.set(item.url, entry);
    await updateIndex(entry);
  });
  chrome.history.onTitleChanged?.addListener(async ({ url, title }) => {
    const map = historyPromise && await historyPromise;
    const old = map?.get(url);
    if (!old) return;
    const entry = rank.prepare({ ...old, title: title ?? "" });
    map.set(url, entry);
    await updateIndex(entry);
  });
  chrome.history.onVisitRemoved.addListener(async ({ allHistory, urls }) => {
    indexPromise = null;
    if (allHistory) {
      historyPromise = null;
    } else if (historyPromise) {
      const map = await historyPromise;
      for (const url of urls) map.delete(url);
      indexPromise = null;
    }
  });
}
