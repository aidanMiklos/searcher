// The searcher's window. It runs in an iframe over the page, or as a toolbar popup on pages where
// extensions aren't allowed. The search itself happens in background_scripts/searcher/.

import "../lib/types.js";
import "../lib/utils.js";
import "../lib/url_utils.js";
import "../lib/settings.js";
import "../lib/keyboard_utils.js";
import * as UIComponentMessenger from "./ui_component_messenger.js";
import * as userSearchEngines from "../background_scripts/user_search_engines.js";
import * as groups from "../background_scripts/searcher/groups.js";

// A page can embed this one, so only believe "?popup" when not embedded.
const isPopup = /^\?(popup$|window=)/.test(location.search) && globalThis.top === globalThis;

const PLACEHOLDERS = {
  omni: "Search tabs, bookmarks and history",
  bookmarks: "Search bookmarks",
  tabs: "Search open tabs",
  history: "Search history",
  commands: "Run a command",
};

const KIND_LABELS = {
  tab: "Open tab",
  bookmark: "Bookmark",
  history: "History",
  command: "Command",
  search: "Web search",
  engine: "Search",
  url: "Address",
  page: "Page",
};

const KIND_SYMBOLS = { command: ">", search: "?", engine: "?", url: "↗" };

const input = document.querySelector("input");
const list = document.querySelector("#results");
const scope = document.querySelector("#scope");

let options = {};
let engine = null; // The user's search engine, once its keyword and a space are typed.
let group = null; // A group of pages from the options, the same way.
let groupsByWord = new Map();
let rows = [];
let selection = -1;
let typed = ""; // What the user typed, while a suggestion's text is shown in its place.
let lastRequest = 0;
let pending = Promise.resolve();
let afterHide = null;
let active = false;

// What is shown before anything is typed. It's drawn at once, and then brought up to date.
let blankRows = null;
const isBlank = () => options.completer === "omni" && !engine && !group && typed.trim() === "";

const settingsLoaded = Settings.onLoaded();

function send(handler, data = {}) {
  return chrome.runtime.sendMessage({ handler, ...data });
}

async function activate(newOptions) {
  options = Object.assign(
    { completer: "omni", query: "", newTab: false, keyword: null, prefixCount: 1 },
    newOptions,
  );
  active = true;
  reset();
  if (!Settings.isLoaded()) await settingsLoaded;
  userSearchEngines.set(Settings.get("searchEngines"));
  groupsByWord = groups.parse(Settings.get("searcherGroups")).groups;
  setEngine(userSearchEngines.keywordToEngine[options.keyword] ?? null);
  input.placeholder = PLACEHOLDERS[options.completer];
  document.body.classList.toggle("commands", options.completer === "commands");
  // Add to what is already there: the user may have typed while Settings loaded.
  input.value = options.query + (options.typedText ?? "") + input.value;
  input.focus();
  onInput();
}

function reset() {
  rows = [];
  selection = -1;
  setEngine(null);
  list.replaceChildren();
}

function setEngine(newEngine) {
  engine = newEngine;
  group = null;
  scope.hidden = !engine;
  scope.textContent = engine?.description ?? "";
}

function setGroup(newGroup) {
  setEngine(null);
  group = newGroup;
  scope.hidden = !group;
  scope.textContent = group?.name ?? "";
}

// --- Searching -----------------------------------------------------------------------------------

function onInput() {
  if (!engine && !group && options.completer === "omni") {
    // "w turing" => search for "turing" with the engine called "w"; "c git" => the page "git" in
    // the group "c".
    const found = input.value.match(/^\s*(\S+)\s+(.*)$/);
    if (found && Object.hasOwn(userSearchEngines.keywordToEngine, found[1])) {
      setEngine(userSearchEngines.keywordToEngine[found[1]]);
      input.value = found[2];
    } else if (found && groupsByWord.has(found[1])) {
      setGroup(groupsByWord.get(found[1]));
      input.value = found[2];
    }
  }
  typed = input.value;
  if (isBlank() && blankRows) showRows(blankRows);
  pending = search();
}

async function search(wait = false) {
  const request = ++lastRequest;
  const result = await send("searcherQuery", {
    query: typed,
    completer: options.completer,
    keyword: engine?.keyword,
    group: group?.word,
    wait,
  });
  if (request !== lastRequest) return pending; // A newer search replaced this one.
  const newRows = result?.rows ?? [];
  if (isBlank() && !result?.partial) blankRows = newRows;
  // Nothing to redraw if it's what is there already; that also keeps the selection.
  if (JSON.stringify(newRows) !== JSON.stringify(rows)) showRows(newRows);
  // The history was still loading. Show what there is, and then the rest.
  if (result?.partial) {
    pending = search(true);
    return pending;
  }
}

function showRows(newRows) {
  rows = newRows;
  // With nothing typed, Enter shouldn't open anything by accident.
  const selectFirst = typed.trim() !== "" || options.selectFirst;
  selection = rows.length > 0 && selectFirst ? 0 : -1;
  render();
}

// --- Drawing -------------------------------------------------------------------------------------

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

// Page titles are untrusted, so everything is added as text, never as HTML.
function highlighted(className, text, terms) {
  const e = el("div", className);
  const lower = text.toLowerCase();
  const ranges = [];
  // Lowercasing can change a string's length in some scripts; skip highlighting for those.
  for (const term of lower.length === text.length ? terms : []) {
    const i = lower.indexOf(term);
    if (i >= 0) ranges.push([i, i + term.length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  let at = 0;
  for (const [start, end] of ranges) {
    if (start < at) continue;
    e.append(text.slice(at, start), el("mark", null, text.slice(start, end)));
    at = end;
  }
  e.append(text.slice(at));
  return e;
}

function iconFor(row) {
  if (row.icon) {
    const icon = el("div", "icon");
    const img = el("img");
    img.src = row.icon;
    img.alt = "";
    icon.append(img);
    return icon;
  }
  const letter = KIND_SYMBOLS[row.kind] ?? row.detail.trim()[0]?.toUpperCase() ?? "";
  return el("div", "icon tile", letter);
}

function render() {
  const terms = typed.toLowerCase().replace(/^\s*[*%^>]/, "").split(/\s+/).filter((t) => t);
  list.replaceChildren(...rows.map((row, i) => {
    const li = el("li");
    li.setAttribute("role", "option");
    const text = el("div", "text");
    text.append(
      highlighted("title", row.title, terms),
      highlighted("detail", row.detail, row.kind === "search" ? [] : terms),
    );
    let label = row.kind === "page" ? row.group : KIND_LABELS[row.kind];
    if (row.kind === "tab" && row.bookmarked) label += " ★";
    li.append(iconFor(row), text, el("div", "kind", label));
    li.addEventListener("mousemove", () => {
      if (selection !== i) select(i);
    });
    li.addEventListener("click", (event) => choose(event));
    // Middle click, as on a link.
    li.addEventListener("auxclick", (event) => {
      if (event.button !== 1) return;
      select(i);
      choose({ shiftKey: true });
    });
    return li;
  }));
  showSelection();
}

function showSelection() {
  [...list.children].forEach((li, i) => {
    li.classList.toggle("selected", i === selection);
    li.setAttribute("aria-selected", i === selection);
  });
  list.children[selection]?.scrollIntoView({ block: "nearest" });
}

function select(i) {
  selection = i;
  // Search suggestions fill in the input, so that they can be edited.
  input.value = rows[i]?.insertText ?? typed;
  showSelection();
}

// --- Acting --------------------------------------------------------------------------------------

function hide(callback = null) {
  if (isPopup) {
    Promise.resolve(callback?.()).finally(() => globalThis.close());
    return;
  }
  // Only act once the overlay is gone, to avoid showing it again when coming back to this tab.
  afterHide = callback;
  active = false;
  input.value = "";
  reset();
  UIComponentMessenger.postMessage({ name: "hide" });
}

async function choose(event) {
  const newTab = options.newTab || event.shiftKey || event.altKey || event.metaKey;
  // Don't act on results for something typed earlier.
  await pending;
  const row = rows[selection];
  const query = engine ? "" : typed;
  const { completer, prefixCount } = options;
  if (!row) return;
  hide(async () => {
    if (!engine) await send("searcherPicked", { query, completer, row });
    switch (row.kind) {
      case "search":
        return await send("launchSearchQuery", { query: row.query, openInNewTab: newTab });
      case "command":
        return await send("runNormalModeCommand", {
          command: row.registryEntry,
          count: prefixCount,
        });
      case "tab":
        if (!newTab) return await send("selectSpecificTab", { id: row.tabId });
    }
    // Bookmarklets always run in the current tab.
    const inNewTab = newTab && !UrlUtils.hasJavascriptProtocol(row.url);
    await send(inNewTab ? "openUrlInNewTab" : "openUrlInCurrentTab", { url: row.url });
  });
}

async function forgetSelected() {
  const row = rows[selection];
  if (!row || !(row.url || row.command) || ["url", "engine"].includes(row.kind) || row.search) {
    return;
  }
  await send("searcherForget", { row });
  pending = search();
}

function move(by) {
  if (rows.length === 0) return;
  // One step before the first and past the last is "nothing selected", unless something's typed.
  const lowest = typed.trim() === "" && !options.selectFirst ? -1 : 0;
  let next = selection + by;
  if (next >= rows.length) next = lowest;
  else if (next < lowest) next = rows.length - 1;
  select(next);
}

function onKeyDown(event) {
  const key = event.key;
  const ctrl = event.ctrlKey && !event.altKey && !event.metaKey;
  // Enter during input-method composition picks a candidate.
  if (event.isComposing) return;
  if (key === "Escape" || (ctrl && (key === "[" || key === "c" && !hasSelection()))) {
    hide();
  } else if (key === "ArrowDown" || (ctrl && (key === "j" || key === "n"))) {
    move(1);
  } else if (key === "ArrowUp" || (ctrl && (key === "k" || key === "p"))) {
    move(-1);
  } else if (key === "Tab") {
    move(event.shiftKey ? -1 : 1);
  } else if (key === "PageDown" || key === "PageUp") {
    if (rows.length > 0) select(key === "PageDown" ? rows.length - 1 : 0);
  } else if (key === "Enter" && ctrl) {
    // Put the selected address in the input, to edit it.
    if (rows[selection]?.url) {
      input.value = rows[selection].url;
      onInput();
    }
  } else if (key === "Enter") {
    choose(event);
  } else if (key === "Delete" && event.shiftKey) {
    forgetSelected();
  } else if (key === "Backspace" && (engine || group) && input.selectionEnd === 0) {
    // Bring back the search engine's or the group's word.
    const keyword = engine?.keyword ?? group.word;
    setEngine(null);
    input.value = keyword + input.value;
    input.setSelectionRange(keyword.length, keyword.length);
    typed = input.value;
    pending = search();
  } else {
    event.stopPropagation();
    return;
  }
  event.preventDefault();
  event.stopPropagation();
}

const hasSelection = () => input.selectionStart !== input.selectionEnd;

input.addEventListener("input", onInput);
input.addEventListener("keydown", onKeyDown);
globalThis.addEventListener("focus", () => input.focus());
document.addEventListener("click", (event) => {
  if (event.target.closest("#searcher")) input.focus();
  else hide();
});

if (isPopup) {
  document.body.classList.add("popup");
  if (location.search !== "?popup") {
    document.body.classList.add("window");
    globalThis.addEventListener("blur", () => globalThis.close());
  }
  // What the shortcut that opened it asked for: bookmarks, or a search engine.
  send("searcherPopupOptions").catch(() => ({})).then((options) => activate(options ?? {}));
} else {
  // Have something to draw as soon as it's opened.
  send("searcherQuery", { query: "", completer: "omni", wait: true }).then((result) => {
    blankRows ??= result?.rows ?? null;
    if (active && isBlank() && rows.length === 0 && blankRows) showRows(blankRows);
  }).catch(() => {});
  UIComponentMessenger.init();
  UIComponentMessenger.registerHandler(({ data }) => {
    if (data.name === "activate") {
      activate(data);
    } else if (data.name === "hidden") {
      const callback = afterHide;
      afterHide = null;
      active = false;
      input.value = "";
      reset();
      callback?.();
    } else if (data.name === "hide") {
      hide();
    }
  });
}
