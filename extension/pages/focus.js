// Focus mode's page: just the text. It runs in an iframe over the page it came from, with the same
// keys as any other page (j, k, /, v, f, ...) plus a few of its own.

import { state } from "./focus_touched.js";
import "./all_content_scripts.js";
import * as UIComponentMessenger from "./ui_component_messenger.js";

globalThis.isVimiumUIComponent = true;

const main = document.querySelector("#text");
const hint = document.querySelector("#hint");
const root = document.documentElement;

const PREFS_KEY = "focusPrefs";
const WIDTHS = [45, 65, 85, 110];
const COLOURS = ["auto", "light", "sepia", "dark"];
const prefs = { size: 21, width: 65, colours: "auto", images: false };

// Where the reader was when the text was shown, to tell whether they moved.
let startY = 0;

// --- Building the text ---------------------------------------------------------------------------

// The text comes from a web page, and this page has the extension's privileges. So it's rebuilt
// from these elements and attributes only.
const MATHML = "http://www.w3.org/1998/Math/MathML";
const MATH_TAGS = new Set(("math semantics annotation mrow mi mn mo ms mtext mspace msup msub " +
  "msubsup mfrac msqrt mroot mover munder munderover mtable mtr mtd mstyle mpadded mphantom " +
  "menclose mmultiscripts mprescripts merror").split(" "));
const HTML_TAGS = new Set(("p h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code em strong b i u s del " +
  "ins sub sup br hr table caption thead tbody tfoot tr th td dl dt dd figure figcaption a img kbd " +
  "samp var mark q cite abbr small div").split(" "));

const isWebUrl = (s) => typeof s === "string" && /^https?:\/\//.test(s);
const isNumber = (s) => /^-?\d{1,6}$/.test(s ?? "");

function build(node) {
  if (typeof node === "string") return document.createTextNode(node);
  const { tag, attrs = {}, children = [] } = node ?? {};
  let e;
  if (HTML_TAGS.has(tag)) e = document.createElement(tag);
  else if (MATH_TAGS.has(tag)) e = document.createElementNS(MATHML, tag);
  else e = document.createDocumentFragment();

  if (tag === "a" && isWebUrl(attrs.href)) {
    e.href = attrs.href;
    e.target = "_top";
    e.rel = "noopener noreferrer";
  } else if (tag === "img" && isWebUrl(attrs.src)) {
    // Loaded only once images are turned on, except formulas.
    if (attrs.formula) {
      e.className = "formula";
      e.src = attrs.src;
    } else {
      e.dataset.src = attrs.src;
    }
    e.alt = String(attrs.alt ?? "");
  } else if (tag === "td" || tag === "th") {
    if (isNumber(attrs.colspan)) e.colSpan = attrs.colspan;
    if (isNumber(attrs.rowspan)) e.rowSpan = attrs.rowspan;
  } else if (tag === "ol" && isNumber(attrs.start)) {
    e.start = attrs.start;
  } else if (tag === "math" && attrs.display === "block") {
    e.setAttribute("display", "block");
  }
  if (tag !== "br" && tag !== "hr" && tag !== "img") e.append(...children.map(build));
  return e;
}

const normalize = (s) => s.replace(/\s+/g, " ").trim();
const blocks = () => main.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, dd, td");

// The block to start at, until the reader does something. The iframe changes size a few times as it
// opens (its styles arrive, the window becomes full screen), and each time the text moves.
let startBlock = null;

function goToStart() {
  if (!state.untouched) return;
  if (startBlock) {
    startBlock.scrollIntoView({ block: "start", behavior: "instant" });
    globalThis.scrollBy({ top: -0.12 * innerHeight, behavior: "instant" });
  } else {
    globalThis.scrollTo(0, 0);
  }
  startY = scrollY;
}

globalThis.addEventListener("resize", goToStart);
function show(article) {
  main.replaceChildren();
  main.lang = article.lang ?? "";
  main.dir = ["rtl", "ltr"].includes(article.dir) ? article.dir : "auto";
  if (!article.isSelection && article.title) {
    const h1 = document.createElement("h1");
    h1.id = "title";
    h1.textContent = article.title;
    main.append(h1);
  }
  main.append(...article.children.map(build));
  // Articles often start with their title again.
  const first = main.querySelector("h1:not(#title), h2");
  if (first && normalize(first.textContent) === normalize(article.title ?? "")) first.remove();
  applyPrefs();

  startBlock = [...blocks()].find((b) => {
    const text = normalize(b.textContent);
    return article.at?.some((at) => text.startsWith(at));
  }) ?? null;
  state.untouched = true;
  goToStart();
  flashHint();
}

function exit() {
  let at = null;
  if (!state.untouched && Math.abs(scrollY - startY) > 40) {
    const top = [...blocks()].find((b) => b.getBoundingClientRect().bottom > 40);
    const text = normalize(top?.textContent ?? "").slice(0, 80);
    if (text.length >= 20) at = text;
  }
  UIComponentMessenger.postMessage({ name: "exit", at });
}

// --- Preferences ---------------------------------------------------------------------------------

function applyPrefs() {
  root.style.setProperty("--size", prefs.size + "px");
  root.style.setProperty("--width", prefs.width + "ch");
  root.dataset.colours = prefs.colours;
  root.dataset.images = prefs.images ? "on" : "off";
  if (prefs.images) {
    for (const img of main.querySelectorAll("img[data-src]")) {
      img.src = img.dataset.src;
      delete img.dataset.src;
    }
  }
}

// Changes a preference, keeping the same text at the top of the screen.
function change(values) {
  const top = [...blocks()].find((b) => b.getBoundingClientRect().bottom > 0);
  const before = top?.getBoundingClientRect().top;
  Object.assign(prefs, values);
  applyPrefs();
  if (top) scrollBy({ top: top.getBoundingClientRect().top - before, behavior: "instant" });
  chrome.storage.local.set({ [PREFS_KEY]: prefs });
}

const next = (list, value) => list[(list.indexOf(value) + 1) % list.length];

let hintTimer = null;
function flashHint() {
  hint.hidden = false;
  hint.classList.remove("gone");
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => hint.classList.add("gone"), 3500);
}

// --- Keys ----------------------------------------------------------------------------------------

const KEYS = {
  Escape: exit,
  q: exit,
  "+": () => change({ size: Math.min(48, prefs.size + 2) }),
  "=": () => change({ size: Math.min(48, prefs.size + 2) }),
  "-": () => change({ size: Math.max(13, prefs.size - 2) }),
  w: () => change({ width: next(WIDTHS, prefs.width) }),
  c: () => change({ colours: next(COLOURS, prefs.colours) }),
  I: () => change({ images: !prefs.images }),
};

// The engine's listeners come first, and stop the keys they handle. So what arrives here isn't
// mapped, and isn't part of another mode (visual, find, hints).
globalThis.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
  const action = Object.hasOwn(KEYS, event.key) ? KEYS[event.key] : null;
  if (!action) return;
  event.preventDefault();
  action();
});

// --- Messages ------------------------------------------------------------------------------------

UIComponentMessenger.init();
UIComponentMessenger.registerHandler(async ({ data }) => {
  if (data.name === "show") {
    await Settings.onLoaded();
    await Utils.populateBrowserInfo();
    Object.assign(prefs, (await chrome.storage.local.get(PREFS_KEY))[PREFS_KEY]);
    const article = await chrome.runtime.sendMessage({ handler: "focusModeTakeArticle" });
    if (article) show(article);
    globalThis.focus();
  } else if (data.name === "hidden") {
    startBlock = null;
    main.replaceChildren();
    HUD.abandon();
  }
});

document.addEventListener("DOMContentLoaded", async () => {
  await Settings.onLoaded();
  DomUtils.injectUserCss();
});
