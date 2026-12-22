// Read mode: JavaScript off in one tab. Firefox gives extensions no switch for a site's scripts,
// so each page this tab loads gets a Content-Security-Policy that allows none. The page's own
// scripts, inline ones and event handlers all stop; the extension's keys still work. It stays on
// across reloads and links in that tab until turned off again, or the tab closes.

// Tab IDs, kept in session storage since the background page can be unloaded meanwhile.
const KEY = "readModeTabs";
let tabs = null;
const loaded = chrome.storage.session.get(KEY).then((items) => {
  tabs = new Set(items[KEY] ?? []);
});
const save = () => chrome.storage.session.set({ [KEY]: [...tabs] });

const CSP = "script-src 'none'; object-src 'none'; worker-src 'none'";

export async function toggle(tab) {
  await loaded;
  if (!/^https?:/.test(tab.url ?? "")) {
    chrome.tabs.sendMessage(tab.id, {
      handler: "showMessage",
      message: "Read mode works only on web pages.",
    }).catch(() => {});
    return;
  }
  if (tabs.has(tab.id)) tabs.delete(tab.id);
  else tabs.add(tab.id);
  await save();
  await chrome.tabs.reload(tab.id, { bypassCache: true });
}

// The response headers of pages and frames loaded in a read-mode tab.
chrome.webRequest.onHeadersReceived.addListener(
  async ({ tabId, responseHeaders }) => {
    await loaded;
    if (!tabs.has(tabId)) return {};
    return {
      responseHeaders: [...responseHeaders, { name: "Content-Security-Policy", value: CSP }],
    };
  },
  { urls: ["http://*/*", "https://*/*"], types: ["main_frame", "sub_frame"] },
  ["blocking", "responseHeaders"],
);

// As uBlock Origin's "no scripting" switch does, also cancel script files outright, so they stay
// off should anything drop the header.
chrome.webRequest.onBeforeRequest.addListener(
  async ({ tabId }) => {
    await loaded;
    return tabs.has(tabId) ? { cancel: true } : {};
  },
  { urls: ["<all_urls>"], types: ["script"] },
  ["blocking"],
);

// Since the page's scripting is formally on, it hides its <noscript> parts, which are often what
// it shows without JavaScript. Show them instead.
function showNoscript() {
  for (const el of document.querySelectorAll("noscript")) {
    const t = document.createElement("template");
    t.innerHTML = el.textContent;
    for (const meta of t.content.querySelectorAll("meta[http-equiv]")) meta.remove();
    el.replaceWith(t.content);
  }
}

chrome.webNavigation.onDOMContentLoaded.addListener(async ({ tabId, frameId }) => {
  await loaded;
  if (!tabs.has(tabId)) return;
  chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: showNoscript })
    .catch(() => {});
});

// The toolbar button says when it's on. Firefox clears a tab's badge when it navigates.
chrome.webNavigation.onCommitted.addListener(async ({ tabId, frameId }) => {
  if (frameId !== 0) return;
  await loaded;
  const on = tabs.has(tabId);
  chrome.action.setBadgeText({ tabId, text: on ? "JS" : "" }).catch(() => {});
  if (on) chrome.action.setBadgeBackgroundColor({ tabId, color: "#b33" }).catch(() => {});
  // null drops the tab's own title, back to the default.
  chrome.action.setTitle({ tabId, title: on ? "Searcher · JavaScript off in this tab" : null })
    .catch(() => {});
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await loaded;
  if (tabs.delete(tabId)) save();
});
