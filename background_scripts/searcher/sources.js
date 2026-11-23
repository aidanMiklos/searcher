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

export async function tabs(currentTabId, incognito) {
  const list = await chrome.tabs.query({});
  await bgUtils.tabRecency.init();
  return list
    // Private tabs are listed only in private windows, and the other way around.
    .filter((t) => t.id !== currentTabId && t.incognito === incognito && t.url)
    .map((t) =>
      rank.prepare({
        kind: "tab",
        url: t.url,
        title: t.title ?? "",
        tabId: t.id,
        icon: t.favIconUrl,
        recency: bgUtils.tabRecency.recencyScore(t.id),
      })
    );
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

export function init() {
  for (const event of ["onCreated", "onRemoved", "onChanged", "onMoved"]) {
    chrome.bookmarks[event].addListener(() => bookmarksPromise = null);
  }
  chrome.history.onVisited.addListener(async (item) => {
    if (!historyPromise || !isSearchable(item.url)) return;
    const map = await historyPromise;
    const old = map.get(item.url);
    map.set(
      item.url,
      historyEntry({
        ...item,
        title: item.title || old?.title,
        visitCount: Math.max(item.visitCount ?? 0, (old?.visits ?? 0) + 1),
        lastVisitTime: item.lastVisitTime ?? Date.now(),
      }),
    );
  });
  chrome.history.onTitleChanged?.addListener(async ({ url, title }) => {
    const entry = historyPromise && (await historyPromise).get(url);
    if (entry) {
      entry.title = title ?? "";
      rank.prepare(entry);
    }
  });
  chrome.history.onVisitRemoved.addListener(async ({ allHistory, urls }) => {
    if (!historyPromise) return;
    if (allHistory) {
      historyPromise = null;
      return;
    }
    const map = await historyPromise;
    for (const url of urls) map.delete(url);
  });
}
