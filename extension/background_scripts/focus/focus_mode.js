// The background half of focus mode: gets the text out of the page, and makes the window full
// screen.

import "../../lib/settings.js";

// Text waiting to be fetched by a tab's focus page.
const articles = new Map();

// --- Full screen ---------------------------------------------------------------------------------

// Window ID -> { tabId, state }: the tab in focus mode, and what the window was like before. Kept
// in session storage, since the background page can be unloaded while someone reads.
const KEY = "focusWindows";
const load = async () => (await chrome.storage.session.get(KEY))[KEY] ?? {};
const save = (windows) => chrome.storage.session.set({ [KEY]: windows });

// Window changes run one at a time. Closing a tab, for one, also activates another, and each wants
// to change the same window.
let queue = Promise.resolve();
function inOrder(fn) {
  return (...args) => {
    queue = queue.then(() => fn(...args)).catch((e) => console.debug("Focus mode:", e));
    return queue;
  };
}

// Window managers apply changes a little later. Returns whether the window got to this state.
async function waitForState(windowId, state) {
  for (let i = 0; i < 40; i++) {
    if ((await chrome.windows.get(windowId)).state === state) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

async function setState(windowId, state) {
  if ((await chrome.windows.get(windowId)).state === state) return true;
  await chrome.windows.update(windowId, { state });
  return await waitForState(windowId, state);
}

// Tabs which should be full screen. Since changes wait for each other, one may no longer be wanted
// by the time it's made.
const wanted = new Set();

const enterFullScreen = inOrder(async (tab) => {
  if (!wanted.has(tab.id)) return;
  const { state } = await chrome.windows.get(tab.windowId);
  if (state === "fullscreen") return;
  const windows = await load();
  windows[tab.windowId] = { tabId: tab.id, state, arrived: false };
  await save(windows);
  windows[tab.windowId].arrived = await setState(tab.windowId, "fullscreen");
  await save(windows);
});

function leaveFullScreen(tabId) {
  wanted.delete(tabId);
  return restoreWindow(tabId);
}

const restoreWindow = inOrder(async (tabId) => {
  const windows = await load();
  for (const [windowId, entry] of Object.entries(windows)) {
    if (entry.tabId !== tabId) continue;
    delete windows[windowId];
    await save(windows);
    const id = Number(windowId);
    const exists = await chrome.windows.get(id).then(() => true, () => false);
    if (!exists) continue;
    // If full screen was asked for but hasn't come yet, it may come any moment.
    if (!entry.arrived) await waitForState(id, "fullscreen");
    // It may have been left with F11 already.
    if ((await chrome.windows.get(id)).state === "fullscreen") await setState(id, entry.state);
  }
});

// Other tabs aren't shown full screen; coming back to this one is.
const onActivated = inOrder(async ({ tabId, windowId }) => {
  const entry = (await load())[windowId];
  if (entry) await setState(windowId, entry.tabId === tabId ? "fullscreen" : entry.state);
});

// --- Showing and hiding --------------------------------------------------------------------------

// The frame with a selection, or else the one with the most text: course sites often show their
// content in a frame.
export function choose(results) {
  return results
    .filter((r) => r.result?.length > 0)
    .sort((a, b) =>
      b.result.isSelection - a.result.isSelection || b.result.length - a.result.length
    )[0];
}

async function cannot(tab) {
  await chrome.action.setBadgeText({ tabId: tab.id, text: "✕" });
  await chrome.action.setTitle({ tabId: tab.id, title: "Searcher: no text to focus on here" });
  setTimeout(async () => {
    await chrome.action.setBadgeText({ tabId: tab.id, text: null }).catch(() => {});
    await chrome.action.setTitle({ tabId: tab.id, title: null }).catch(() => {});
  }, 2500);
}

export async function toggle(tab) {
  let results;
  try {
    const wasShowing = await chrome.tabs.sendMessage(
      tab.id,
      { handler: "focusModeHide" },
      { frameId: 0 },
    );
    if (wasShowing) return;
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: ["vendor/Readability.js", "content_scripts/focus_extract.js"],
    });
  } catch (error) {
    console.debug("Focus mode:", error);
    return await cannot(tab);
  }
  const best = choose(results);
  if (!best) return await cannot(tab);
  articles.set(tab.id, best.result);
  await chrome.tabs.sendMessage(
    tab.id,
    { handler: "focusModeShow", canReturn: best.frameId === 0 && !best.result.isSelection },
    { frameId: 0 },
  );
  wanted.add(tab.id);
  await enterFullScreen(tab);
}

// Called by the focus page, once.
export function takeArticle({ tabId }) {
  const article = articles.get(tabId) ?? null;
  articles.delete(tabId);
  return article;
}

export function exited({ tabId }) {
  return leaveFullScreen(tabId);
}

export function init() {
  chrome.tabs.onActivated.addListener(onActivated);
  chrome.tabs.onRemoved.addListener((tabId) => {
    articles.delete(tabId);
    leaveFullScreen(tabId);
  });
  // Following a link or reloading ends focus mode.
  chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
    if (frameId === 0) leaveFullScreen(tabId);
  });
  chrome.commands.onCommand.addListener((name, tab) => {
    if (name === "focus-mode" && tab) toggle(tab);
  });
}
