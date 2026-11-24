//
// This wraps the searcher iframe, which we inject into the page. Adapted from Vimium's vomnibar.js.
//
const Searcher = {
  searcherUI: null,

  // sourceFrameId here (and below) is the ID of the frame from which this request originates, which
  // may be different from the current frame.

  activate(sourceFrameId, registryEntry) {
    const options = Object.assign({}, registryEntry.options, { completer: "omni" });
    this.open(sourceFrameId, options);
  },

  activateInNewTab(sourceFrameId, registryEntry) {
    const options = Object.assign({}, registryEntry.options, { completer: "omni", newTab: true });
    this.open(sourceFrameId, options);
  },

  activateTabSelection(sourceFrameId) {
    this.open(sourceFrameId, {
      completer: "tabs",
      selectFirst: true,
    });
  },

  activateBookmarks(sourceFrameId, registryEntry) {
    const options = Object.assign({}, registryEntry.options, {
      completer: "bookmarks",
      selectFirst: true,
    });
    this.open(sourceFrameId, options);
  },

  activateCommandSelection(sourceFrameId, registryEntry) {
    const options = Object.assign({}, registryEntry.options, {
      completer: "commands",
      selectFirst: true,
    });
    this.open(sourceFrameId, options);
  },

  activateBookmarksInNewTab(sourceFrameId, registryEntry) {
    const options = Object.assign({}, registryEntry.options, {
      completer: "bookmarks",
      selectFirst: true,
      newTab: true,
    });
    this.open(sourceFrameId, options);
  },

  activateEditUrl(sourceFrameId) {
    this.open(sourceFrameId, {
      completer: "omni",
      selectFirst: false,
      query: globalThis.location.href,
    });
  },

  activateEditUrlInNewTab(sourceFrameId) {
    this.open(sourceFrameId, {
      completer: "omni",
      selectFirst: false,
      query: globalThis.location.href,
      newTab: true,
    });
  },

  // Opens the searcher, or closes it if it's open. Called when the toolbar button or the browser-wide
  // shortcut is pressed, which works on sites where the normal-mode keys are excluded too.
  async toggle(options) {
    if (this.searcherUI?.showing) {
      return await this.searcherUI.hide();
    }
    if (this.isOpening) {
      return;
    }
    await Settings.onLoaded();
    await this.open(0, options);
  },

  init() {
    if (!this.searcherUI) {
      this.searcherUI = new UIComponent();
      this.searcherUI.load("pages/searcher.html", "searcher-frame");
    }
  },

  // Until the searcher's iframe has loaded and taken the focus, keys go to the page. On the first
  // use in a page that takes long enough that a quick typist's first few keys would be lost, or run
  // as commands. So capture the text typed while the searcher is loading, and pass it on.
  //
  // This listens directly rather than through a Mode, because modes get no keys on excluded sites.
  // It's installed at document_start, so that it runs before the page's own listeners.
  isOpening: false,
  typedText: "",
  wasCancelled: false,

  // The browser-wide shortcut. The page gets a key before the browser does, so it can be handled
  // here at once, rather than by way of the background page. Only the top frame does: elsewhere the
  // browser handles it.
  shortcut: null,

  async loadShortcut() {
    if (!DomUtils.isTopFrame()) return;
    const key = "searcherShortcut";
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "session" && changes[key]) this.shortcut = changes[key].newValue;
    });
    this.shortcut ??= (await chrome.storage.session.get(key))[key];
  },

  isShortcut(event) {
    if (!this.shortcut) return false;
    const parts = this.shortcut.split("+");
    const key = parts.pop();
    const has = (name) => parts.includes(name);
    if (
      event.ctrlKey !== (has("Ctrl") || has("MacCtrl")) || event.altKey !== has("Alt") ||
      event.shiftKey !== has("Shift") || event.metaKey !== has("Command")
    ) {
      return false;
    }
    if (key === "Space") return event.code === "Space";
    return event.key.toUpperCase() === key.toUpperCase();
  },

  // Loads the searcher's page ahead of time, when a key is pressed which may begin the shortcut.
  prepare(event) {
    if (this.searcherUI || !this.shortcut || !Settings.isLoaded()) return;
    const modifier = { Control: "Ctrl", Alt: "Alt", Meta: "Command" }[event.key];
    if (!modifier || !this.shortcut.split("+").includes(modifier)) return;
    if (!(document.documentElement instanceof HTMLElement) || !document.head) return;
    this.init();
  },

  installKeyBuffer() {
    this.loadShortcut();
    const onKey = (event) => {
      if (!event.isTrusted) return;
      if (event.type === "keydown" && !this.isOpening && chrome.runtime?.id != null) {
        this.prepare(event);
        if (this.isShortcut(event)) {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (!event.repeat) this.toggle({ completer: "omni" });
          return;
        }
      }
      if (!this.isOpening) return;
      if (event.type === "keydown") {
        if (event.key === "Escape") {
          this.wasCancelled = true;
        } else if (event.key === "Backspace") {
          this.typedText = this.typedText.slice(0, -1);
        } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          this.typedText += event.key;
        }
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const type of ["keydown", "keypress", "keyup"]) {
      globalThis.addEventListener(type, onKey, true);
    }
  },

  // Opens the searcher.
  // - options:
  //     completer: The kind of results to show: omni, bookmarks, tabs, history or commands.
  //     query: Optional. Text to prefill.
  //     selectFirst: Optional. Whether to select the first entry.
  //     newTab: Optional. Whether to open the result in a new tab.
  //     keyword: A keyword which will scope the search to a user search engine.
  async open(sourceFrameId, options) {
    if (this.isOpening) {
      return;
    }
    this.isOpening = true;
    this.typedText = "";
    this.wasCancelled = false;
    // If the page blocks our iframe, don't swallow its keys forever.
    const giveUp = setTimeout(() => this.isOpening = false, 3000);
    try {
      this.init();
      chrome.runtime.sendMessage({ handler: "searcherWarm" });
      // The searcher cannot coexist with the help dialog (it causes focus issues).
      HelpDialog.abort();
      await this.searcherUI.iframePort;
      if (this.wasCancelled) {
        return;
      }
      await this.searcherUI.show(
        Object.assign({}, options, { name: "activate", typedText: this.typedText }),
        { sourceFrameId, focus: true },
      );
    } finally {
      clearTimeout(giveUp);
      this.isOpening = false;
    }
  },
};

globalThis.Searcher = Searcher;
