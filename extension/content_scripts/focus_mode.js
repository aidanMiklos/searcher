// Shows focus mode's page over this one. The text itself goes from the background page to the
// iframe, not through here.
const FocusMode = {
  ui: null,

  isShowing() {
    return this.ui?.showing ?? false;
  },

  async show({ canReturn }) {
    if (!DomUtils.isTopFrame()) return;
    await Settings.onLoaded();
    this.canReturn = canReturn;
    if (!this.ui) {
      this.ui = new UIComponent();
      this.ui.load("pages/focus.html", "focus-mode-frame", (event) => this.onMessage(event));
      // Closing the launcher or the help dialog focuses the page. Give it back to the text.
      globalThis.addEventListener(
        "focus",
        forTrusted((event) => {
          if (event.target === window && this.isShowing()) this.ui.iframeElement.focus();
          return true;
        }),
        true,
      );
    }
    // Without `focus`, the component isn't hidden whenever the page gets the focus.
    await this.ui.show({ name: "show" });
    this.ui.iframeElement.focus();
  },

  onMessage({ data }) {
    if (data?.name === "exit") this.hide(data.at);
  },

  // Returns whether it was showing.
  hide(at) {
    if (!this.isShowing()) return false;
    this.ui.hide(false);
    globalThis.focus();
    chrome.runtime.sendMessage({ handler: "focusModeExited" });
    if (at && this.canReturn) this.scrollTo(at);
    return true;
  },

  // Scrolls the page to where the reader got to.
  scrollTo(at) {
    const normalize = (s) => s.replace(/\s+/g, " ").trim();
    for (const e of document.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, dd, td")) {
      if (normalize(e.textContent).startsWith(at)) {
        e.scrollIntoView({ block: "start", behavior: "instant" });
        // Keep clear of headers which stay at the top.
        globalThis.scrollBy({ top: -100, behavior: "instant" });
        return;
      }
    }
  },
};

globalThis.FocusMode = FocusMode;
