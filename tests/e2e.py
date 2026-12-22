#!/usr/bin/env python3
"""Drives the extension in a real Firefox with a throwaway profile. Run: python3 tests/e2e.py [filter]

Keys are sent through Firefox's text input processor, so they take the same path as real ones,
including the browser-wide shortcut.
"""
import http.server
import pathlib
import shutil
import sys
import tempfile
import threading
import time
import traceback

from marionette import Firefox

ROOT = pathlib.Path(__file__).resolve().parent.parent / "extension"

PAGES = {
    "/": "<title>Start page</title><h1>Start</h1><a href='/alpha'>Alpha link</a>"
         "<a href='/beta'>Beta link</a><input id=box><p>needle one</p><p>needle two</p>"
         "<div style='height:5000px'></div>",
    "/alpha": "<title>Alpha document</title><p>alpha</p><a href='/beta'>next</a>",
    "/beta": "<title>Beta document</title><p>beta</p>",
    "/gamma": "<title>Gamma beta notes</title><p>gamma</p>",
    "/excluded": "<title>Excluded</title><script>addEventListener('keydown',e=>"
                 "document.documentElement.dataset.keys=(document.documentElement.dataset.keys||'')"
                 "+e.key,true)</script>",
    "/frames": "<title>Frames</title><iframe src='/alpha'></iframe><iframe src='/'></iframe>",
    "/doc.pdf": "%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]"
                "/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n"
                "trailer<</Root 1 0 R>>",
    "/scripted": "<title>Scripted</title><p id=out>static</p><noscript><p id=ns>NOSCRIPT</p></noscript>"
                 "<script>document.getElementById('out').textContent='script ran'</script>",
    "/evil": "<title>Evil</title><script>got=[];addEventListener('message',e=>got.push(e.data))"
             "</script>",
}


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        body = PAGES.get(path, "").encode()
        self.send_response(200 if body else 404)
        self.send_header("Content-Type", "application/pdf" if path.endswith(".pdf")
                         else "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


SERVER = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=SERVER.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{SERVER.server_port}"

TIP = """
const [keys] = args;
const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
tip.beginInputTransactionForTests(window);
const CODES = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, ArrowDown: 40,
  ArrowUp: 38, " ": 32, Control: 17, Shift: 16, Alt: 18 };
const make = (key) => new window.KeyboardEvent("", {
  key, keyCode: CODES[key] ?? key.toUpperCase().charCodeAt(0),
  code: key === " " ? "Space" : /^[a-z]$/i.test(key) ? "Key" + key.toUpperCase()
    : ["Control", "Shift", "Alt"].includes(key) ? key + "Left" : key.length > 1 ? key : "",
});
for (const combo of keys) {
  const parts = combo.length > 1 && combo.includes("+") ? combo.split("+") : [combo];
  const events = parts.map((p) => make(p === "Space" ? " " : p));
  for (const e of events) tip.keydown(e);
  for (const e of events.reverse()) tip.keyup(e);
  await new Promise((r) => window.setTimeout(r, 15));
}
"""

# Runs in the extension's background page.
BACKGROUND = """
const ext = WebExtensionPolicy.getByID("searcher@local").extension;
await ext.wakeupBackground?.();
"""

FIND_FRAME = """
for (const e of document.documentElement.children) {
  const f = e.shadowRoot?.querySelector("iframe." + args[0]);
  if (f) return f;
}
return null;
"""

POPUP_STATE = """
const b = [...document.querySelectorAll("panel browser")]
  .find((b) => b.currentURI?.spec.endsWith("/pages/searcher.html?popup"));
return b?.closest("panel").state ?? null;
"""


class Test:
    def __init__(self, ff):
        self.ff = ff

    def keys(self, *keys):
        result = self.ff.chrome(TIP, list(keys))
        assert not (isinstance(result, dict) and result.get("jsError")), result

    def type(self, text):
        self.keys(*text)

    def go(self, path):
        self.ff.go(path if ":" in path else BASE + path)
        time.sleep(0.6)

    def in_searcher(self, code, name="searcher-frame"):
        frame = self.ff.js(FIND_FRAME, name)
        if not frame:
            raise RuntimeError(f"no {name} in this page")
        if "jsError" in frame:
            raise RuntimeError(frame["jsError"])
        self.ff("WebDriver:SwitchToFrame", {"element": list(frame.values())[0], "focus": False})
        try:
            result = self.ff.js(code)
        finally:
            self.ff("WebDriver:SwitchToFrame", {"id": None, "focus": False})
        if isinstance(result, dict) and "jsError" in result:
            raise RuntimeError(result["jsError"])
        return result

    def rows(self):
        return self.in_searcher(
            "return [...document.querySelectorAll('li')].map(li => ({"
            "title: li.querySelector('.title').textContent, detail: li.querySelector('.detail').textContent,"
            "kind: li.querySelector('.kind').textContent, selected: li.className === 'selected'}))")

    def showing(self):
        return self.ff.js(
            "return [...document.documentElement.children].some(e => e.shadowRoot?.querySelector("
            "'iframe.searcher-frame.vimium-ui-component-visible'))")

    def open(self, text=None):
        self.keys("Control+Space")
        self.until(self.showing, "the searcher opens")
        time.sleep(0.4)
        if text:
            self.type(text)
            time.sleep(0.5)

    def until(self, condition, what, seconds=6):
        end = time.time() + seconds
        while time.time() < end:
            try:
                value = condition()
                if value:
                    return value
                last = value
            except RuntimeError as error:
                last = error
            time.sleep(0.1)
        raise AssertionError(f"never happened: {what} (last: {last})")

    def url(self):
        return self.ff.chrome("return gBrowser.selectedBrowser.currentURI.spec")

    def at(self, path):
        self.until(lambda: self.url() == (path if ":" in path else BASE + path), "reach " + path)
        time.sleep(0.4)

    def tabs(self):
        return self.ff.chrome("return gBrowser.tabs.length")

    def follow(self):
        """Points Marionette at the tab the browser is showing."""
        i = self.ff.chrome("return gBrowser.tabs.indexOf(gBrowser.selectedTab)")
        handles = self.ff.chrome("""const { NavigableManager } = ChromeUtils.importESModule(
            "chrome://remote/content/shared/NavigableManager.sys.mjs");
          return gBrowser.tabs.map((t) => NavigableManager.getIdForBrowser(t.linkedBrowser));""")
        self.ff("WebDriver:SwitchToWindow", {"handle": handles[i], "focus": False})

    def fresh(self):
        """Leaves one tab, showing the start page."""
        self.ff.chrome("""const tab = gBrowser.addTab("about:blank", { triggeringPrincipal:
            Services.scriptSecurityManager.getSystemPrincipal() });
          gBrowser.selectedTab = tab;
          gBrowser.removeAllTabsBut(tab, { animate: false, skipWarnAboutClosingTabs: true });
          window.focus();""")
        time.sleep(0.3)
        self.follow()
        time.sleep(0.3)

    def scroll(self):
        return self.ff.js("return scrollY")


def selected(rows):
    return next((r for r in rows if r["selected"]), None)


# --- The searcher --------------------------------------------------------------------------------

def test_open_and_close(t):
    t.go("/")
    t.open()
    t.keys("Escape")
    t.until(lambda: not t.showing(), "Escape closes")
    t.open()
    t.keys("Control+Space")
    t.until(lambda: not t.showing(), "the shortcut closes")
    t.keys("j")  # The page has the focus back.
    t.until(lambda: t.scroll() > 0, "keys work after closing")


def test_finds_history(t):
    for path in ("/alpha", "/beta", "/gamma", "/"):
        t.go(path)
    t.open("alpha doc")
    assert selected(t.rows())["title"] in ("alpha doc", "Alpha document"), t.rows()
    assert any(r["title"] == "Alpha document" for r in t.rows())
    t.keys("Escape")


def test_learns(t):
    t.go("/")
    t.open("beta")
    rows = t.rows()
    i = next(i for i, r in enumerate(rows) if r["title"] == "Gamma beta notes")
    now = next(i for i, r in enumerate(rows) if r["selected"])
    t.keys(*["ArrowDown"] * (i - now), "Enter")
    t.at("/gamma")
    t.go("/")
    for text in ("b", "be", "beta"):
        t.open(text)
        assert selected(t.rows())["title"] == "Gamma beta notes", (text, t.rows())
        t.keys("Escape")
        t.until(lambda: not t.showing(), "close")


def test_forgets(t):
    t.go("/")
    t.open("be")
    t.keys("Shift+Delete")
    time.sleep(0.5)
    assert all(r["title"] != "Gamma beta notes" for r in t.rows()), t.rows()
    t.keys("Escape")


def test_typing_at_once(t):
    """Keys pressed while the searcher loads aren't lost, and the page doesn't get them."""
    t.go("/?fresh")
    t.keys("Control+Space", *"alpha")
    t.until(lambda: t.in_searcher("return document.querySelector('input').value") == "alpha",
            "typed text arrives in order")
    assert t.scroll() == 0
    t.keys("Escape")


def test_address_and_search_rows(t):
    t.go("/")
    t.open("example.org")
    assert t.rows()[0]["kind"] == "Address", t.rows()
    t.keys("Escape")
    t.until(lambda: not t.showing(), "close")
    t.open("how to tie a tie")
    assert selected(t.rows())["kind"] == "Web search", t.rows()
    t.keys("Escape")


def test_enter_before_results(t):
    t.go("/")
    t.open()
    t.keys(*(BASE + "/alpha"), "Enter")
    t.at("/alpha")


def test_new_tab_and_switch(t):
    t.go("/")
    n = t.tabs()
    t.open(BASE + "/beta")
    t.keys("Shift+Enter")
    t.at("/beta")
    t.follow()
    assert t.tabs() == n + 1
    t.open("%start")
    assert selected(t.rows())["kind"].startswith("Open tab"), t.rows()
    t.keys("Enter")
    t.at("/")
    assert t.tabs() == n + 1
    t.ff.chrome("gBrowser.removeTab(gBrowser.tabs[gBrowser.tabs.length - 1])")


def shift_enter_opens(t, start, text, kind, wanted):
    """Shift+Enter on the row of this kind opens a tab, shows it, and leaves the old one alone."""
    t.fresh()
    t.go(start)
    n = t.tabs()
    t.open(text)
    rows = t.rows()
    i = next((i for i, r in enumerate(rows) if r["kind"].startswith(kind)), None)
    assert i is not None, (kind, rows)
    now = next((i for i, r in enumerate(rows) if r["selected"]), -1)
    t.keys(*["ArrowDown" if i > now else "ArrowUp"] * abs(i - now))
    time.sleep(0.2)
    t.keys("Shift+Enter")
    t.until(lambda: t.tabs() == n + 1, f"{kind}: a new tab opens")
    t.until(lambda: t.ff.chrome("return gBrowser.selectedTab !== gBrowser.tabs[0]"), "it's shown")
    t.until(lambda: wanted in t.url(), f"{kind}: it shows {wanted}")
    old = t.ff.chrome("return gBrowser.tabs[0].linkedBrowser.currentURI.spec")
    assert old == BASE + start, (kind, old)


def test_shift_enter_on_every_kind(t):
    t.go("/gamma")
    shift_enter_opens(t, "/alpha", "gamma notes", "History", "/gamma")
    t.ff.chrome("""const { PlacesUtils } = ChromeUtils.importESModule(
        "resource://gre/modules/PlacesUtils.sys.mjs");
      await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.toolbarGuid,
        url: args[0] + "/beta?marked", title: "Quokka page" });""", BASE)
    shift_enter_opens(t, "/alpha", "quokka", "Bookmark", "/beta?marked")
    shift_enter_opens(t, "/alpha", BASE + "/frames?x", "Address", "/frames?x")
    shift_enter_opens(t, "/alpha", "zxqv nothing matches", "Web search", "zxqv")
    shift_enter_opens(t, "/alpha", "w zxqv", "Search", "zxqv")


def test_shift_enter_on_an_open_tab(t):
    t.go("/gamma")
    t.ff.chrome("""const p = Services.scriptSecurityManager.getSystemPrincipal();
      gBrowser.selectedTab = gBrowser.addTab(args[0], { triggeringPrincipal: p });""", BASE + "/alpha")
    time.sleep(1)
    t.follow()
    n = t.tabs()
    t.open("%gamma")
    t.keys("Shift+Enter")
    t.until(lambda: t.tabs() == n + 1, "another tab of it opens")
    t.until(lambda: t.url() == BASE + "/gamma", "and is shown")


def test_shift_enter_in_the_popup(t):
    t.go("about:support")
    n = t.tabs()
    t.keys("Control+Space")
    t.until(lambda: t.ff.chrome(POPUP_STATE) == "open", "a popup opens")
    time.sleep(0.8)
    t.ff.chrome("""const b = [...document.querySelectorAll("panel browser")]
      .find((b) => b.currentURI?.spec.endsWith("/pages/searcher.html?popup")); b.focus();""")
    t.type(BASE + "/beta")
    time.sleep(0.5)
    t.keys("Shift+Enter")
    t.until(lambda: t.tabs() == n + 1, "a new tab opens")
    t.at("/beta")


def test_bookmarks(t):
    t.ff.chrome("""const { PlacesUtils } = ChromeUtils.importESModule(
        "resource://gre/modules/PlacesUtils.sys.mjs");
      await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.toolbarGuid,
        url: args[0] + "/alpha", title: "Zebra crossing" });""", BASE)
    t.go("/")
    t.open("*zebra")
    assert selected(t.rows())["kind"] == "Bookmark", t.rows()
    t.keys("Enter")
    t.at("/alpha")


def test_commands(t):
    t.go("/")
    t.open(">bottom of the page")
    assert selected(t.rows())["detail"] == "scrollToBottom", t.rows()
    t.keys("Enter")
    t.until(lambda: t.scroll() > 1000, "the command runs")


def test_read_mode(t):
    """:read turns the page's JavaScript off, and on again."""
    out = lambda: t.ff.js("return document.getElementById('out')?.textContent")
    t.go("/scripted")
    t.until(lambda: out() == "script ran", "the script runs")
    t.open(">read")
    assert selected(t.rows())["detail"] == "toggleReadMode", t.rows()
    t.keys("Enter")
    t.until(lambda: out() == "static", "the script is blocked")
    assert t.ff.js("return !!document.getElementById('ns')"), "noscript shown"
    t.ff.go(BASE + "/scripted")
    t.until(lambda: out() == "static", "still blocked after a reload")
    t.open(":read")
    assert selected(t.rows())["detail"] == "toggleReadMode", t.rows()
    t.keys("Enter")
    t.until(lambda: out() == "script ran", "the script runs again")


def test_engine_keyword(t):
    t.go("/")
    t.open("w tu")
    scope = t.in_searcher("return document.querySelector('#scope').textContent")
    assert scope == "Wikipedia", scope
    assert t.rows()[0]["title"] == "tu", t.rows()
    t.keys("Escape")


def test_search_shortcuts(t):
    """Ctrl+Alt+B, Y and W, and the page keys gb, gy and gw, open the launcher on bookmarks,
    YouTube and Wikipedia."""
    scope = lambda: t.in_searcher(
        "return [document.querySelector('#scope').textContent, document.querySelector('input').placeholder]")
    for keys, want in [(["Control+Alt+b"], "Search bookmarks"), (["g", "b"], "Search bookmarks"),
                       (["Control+Alt+y"], "YouTube"), (["g", "y"], "YouTube"),
                       (["Control+Alt+w"], "Wikipedia"), (["g", "w"], "Wikipedia")]:
        t.go("/")
        t.keys(*keys)
        t.until(t.showing, f"{keys} opens the searcher")
        time.sleep(0.4)
        assert want in scope(), (keys, scope())
        t.keys("Escape")
        t.until(lambda: not t.showing(), "the searcher closes")


def test_search_shortcut_on_pdf(t):
    """Ctrl+Alt+W works in the PDF viewer too: its popup searches Wikipedia."""
    t.go("/doc.pdf")
    time.sleep(0.5)
    t.keys("Control+Alt+w")
    t.until(lambda: t.ff.chrome(POPUP_STATE) == "open", "a popup opens")
    time.sleep(0.8)
    t.ff.chrome("""const b = [...document.querySelectorAll("panel browser")]
      .find((b) => b.currentURI?.spec.endsWith("/pages/searcher.html?popup")); b.focus();""")
    t.type("turing")
    time.sleep(0.5)
    t.keys("Enter")
    t.until(lambda: "wikipedia.org" in t.url() and "turing" in t.url().lower(), "it searches Wikipedia")


def test_group(t):
    """"t " searches only the group, "t al" opens its page, and Backspace leaves the group."""
    t.go("/")
    t.open("t ")
    scope = t.in_searcher("return document.querySelector('#scope').textContent")
    assert scope == "Test pages", scope
    assert [r["title"] for r in t.rows()] == ["Alpha page", "Beta page", "Gamma search"], t.rows()
    t.type("be")
    t.until(lambda: selected(t.rows()) and selected(t.rows())["title"] == "Beta page", "Beta first")
    assert t.rows()[0]["kind"] == "Test pages", t.rows()
    t.keys("Enter")
    t.at("/beta")
    t.open("t q two words")
    t.until(lambda: t.rows() and t.rows()[0]["title"] == "two words", "a search row")
    t.keys("Enter")
    t.at("/gamma?q=two+words")
    t.open("t ")
    t.keys("Backspace")
    t.until(lambda: t.in_searcher("return document.querySelector('#scope').hidden"), "group left")
    assert t.in_searcher("return document.querySelector('input').value") == "t"
    t.keys("Escape")


def test_excluded_site(t):
    """The shortcut works where the Vim keys are off, and the page never sees what is typed."""
    t.go("/excluded")
    seen = lambda: t.ff.js("return document.documentElement.dataset.keys ?? ''")
    t.type("jj")
    t.until(lambda: seen() == "jj", "the page gets its own keys")
    t.keys("Control+Space", *"dd")
    t.until(t.showing, "opens on an excluded site")
    t.until(lambda: t.in_searcher("return document.querySelector('input').value") == "dd", "typed")
    assert "d" not in seen(), seen()
    t.keys("Escape")
    t.until(lambda: not t.showing(), "closes")
    t.type("x")
    t.until(lambda: "x" in seen(), "focus returns")


def test_popup_on_restricted_page(t):
    t.go("about:support")
    t.keys("Control+Space")
    t.until(lambda: t.ff.chrome(POPUP_STATE) == "open", "a popup opens")
    time.sleep(0.8)
    # Firefox focuses popups itself for real key presses, but not for synthesized ones. main() turns
    # off popups without a user gesture, so it opening at all shows that it counts as one.
    t.ff.chrome("""const b = [...document.querySelectorAll("panel browser")]
      .find((b) => b.currentURI?.spec.endsWith("/pages/searcher.html?popup")); b.focus();""")
    t.type(BASE + "/beta")
    time.sleep(0.5)
    t.keys("Enter")
    t.at("/beta")


def test_popup_on_pdf(t):
    """The PDF viewer has a web address but no content script: the toolbar popup opens, not a
    window of its own, which Wayland would put in a corner."""
    t.go("/doc.pdf")
    time.sleep(0.5)  # the page finishes loading, so the background knows it has no script
    t.keys("Control+Space")
    t.until(lambda: t.ff.chrome(POPUP_STATE) == "open", "a popup opens")
    count = "return [...Services.wm.getEnumerator('navigator:browser')].length"
    assert t.ff.chrome(count) == 1, "no window of its own"
    t.keys("Escape")


def test_button(t):
    t.go("/")
    t.ff.chrome("""document.querySelector(
      "#searcher_local-browser-action .unified-extensions-item-action-button,"
      + "#searcher_local-BAP").click()""")
    t.until(t.showing, "the toolbar button opens the overlay")
    t.keys("Escape")


def test_page_cannot_use_searcher(t):
    """A page which embeds the searcher's page gets nothing out of it."""
    t.go("/evil")
    uuid = t.ff.chrome("return WebExtensionPolicy.getByID('searcher@local').mozExtensionHostname")
    frame = t.ff.js("""const f = document.createElement("iframe");
      f.src = "moz-extension://" + args[0] + "/pages/searcher.html?popup";
      f.width = f.height = 400;
      document.body.append(f); await new Promise(r => f.onload = r);
      f.contentWindow.postMessage("guess", "*", [new MessageChannel().port2]); return f;""", uuid)
    time.sleep(1)
    t.ff("WebDriver:SwitchToFrame", {"element": list(frame.values())[0], "focus": False})
    try:
        assert t.ff.js("return document.querySelectorAll('li').length") == 0
    finally:
        t.ff("WebDriver:SwitchToFrame", {"id": None, "focus": False})


# --- The Vim keys --------------------------------------------------------------------------------

def test_scrolling(t):
    t.go("/")
    t.keys("j", "j")
    t.until(lambda: t.scroll() > 60, "j scrolls")
    t.keys("Shift+G")
    t.until(lambda: t.scroll() > 3000, "G goes to the bottom")
    time.sleep(0.6)  # Let the smooth scroll finish.
    t.keys("g", "g")
    t.until(lambda: t.scroll() == 0, "gg goes to the top")
    t.keys("2", "d")
    t.until(lambda: t.scroll() > 300, "counts work")


def hints(t):
    return t.ff.js("""const out = [];
      const walk = (root) => { for (const e of root.querySelectorAll("*")) {
        if (e.classList.contains("vimiumHintMarker")) out.push(e.textContent.trim());
        if (e.shadowRoot) walk(e.shadowRoot);
      } };
      walk(document); return out.filter(x => x);""")


def test_link_hints(t):
    t.go("/")
    t.keys("f")
    shown = t.until(lambda: len(hints(t)) >= 3 and hints(t), "hints appear")
    t.type(shown[0].lower())
    t.until(lambda: t.url() != BASE + "/" or
            t.ff.js("return document.activeElement.id") == "box", "a hint does something")


def test_hints_in_frames(t):
    t.go("/frames")
    t.keys("f")

    def in_first_frame():
        t.ff("WebDriver:SwitchToFrame", {"id": 0, "focus": False})
        try:
            return hints(t)
        finally:
            t.ff("WebDriver:SwitchToFrame", {"id": None, "focus": False})

    t.until(in_first_frame, "a hint appears inside the frame")
    t.keys("Escape")


def test_find(t):
    t.go("/")
    t.keys("/")
    time.sleep(0.8)
    t.type("needle")
    time.sleep(0.3)
    t.keys("Enter")
    t.until(lambda: t.ff.js("return getSelection().toString()") == "needle", "find selects")
    first = t.ff.js("return getSelection().anchorNode.textContent")
    t.keys("n")
    t.until(lambda: t.ff.js("return getSelection().anchorNode.textContent") != first, "n moves on")
    t.keys("Escape")


def test_insert_mode(t):
    t.go("/")
    t.keys("g", "i")
    t.until(lambda: t.ff.js("return document.activeElement.id") == "box", "gi focuses an input")
    t.type("jf")
    t.until(lambda: t.ff.js("return document.querySelector('#box').value") == "jf", "typing works")
    t.keys("Escape")
    t.until(lambda: t.ff.js("return document.activeElement.id") != "box", "Escape leaves it")


def test_tabs_and_history(t):
    t.go("/alpha")
    t.go("/beta")
    t.keys("Shift+H")
    t.at("/alpha")
    t.keys("Shift+L")
    t.at("/beta")
    n = t.tabs()
    t.keys("y", "t")
    t.until(lambda: t.tabs() == n + 1, "yt duplicates")
    time.sleep(1)
    t.keys("x")
    t.until(lambda: t.tabs() == n, "x closes")
    time.sleep(0.5)
    t.keys("Shift+X")
    t.until(lambda: t.tabs() == n + 1, "X restores")
    time.sleep(1)
    t.ff.chrome("gBrowser.removeTab(gBrowser.selectedTab)")


def test_o_and_b_open_searcher(t):
    for key, placeholder in (("o", "Search tabs"), ("b", "Search bookmarks"),
                             ("Shift+T", "Search open tabs"), ("Shift+:", "Run a command")):
        t.go("/")
        t.keys(key)
        t.until(t.showing, key + " opens the searcher")
        t.until(lambda: t.in_searcher("return document.querySelector('input').placeholder")
                .startswith(placeholder), placeholder)
        t.keys("Escape")
        t.until(lambda: not t.showing(), "closes")


def test_visual_mode_and_marks(t):
    t.go("/")
    t.keys("Shift+G")
    t.until(lambda: t.scroll() > 3000, "at the bottom")
    t.keys("m", "a")
    time.sleep(0.5)
    t.keys("g", "g")
    t.until(lambda: t.scroll() == 0, "at the top")
    t.keys("`", "a")
    t.until(lambda: t.scroll() > 3000, "the mark is found")


def test_help(t):
    t.go("/")
    t.keys("?")
    t.until(lambda: t.ff.js(
        "return [...document.documentElement.children].some(e => e.shadowRoot?.querySelector("
        "'iframe.vimium-help-dialog-frame.vimium-ui-component-visible'))"), "help opens")
    t.keys("Escape")


def test_options_page(t):
    uuid = t.ff.chrome("return WebExtensionPolicy.getByID('searcher@local').mozExtensionHostname")
    t.ff.chrome("""const p = Services.scriptSecurityManager.getSystemPrincipal();
      gBrowser.selectedTab = gBrowser.addTab("moz-extension://" + args[0] + "/pages/options.html",
        { triggeringPrincipal: p });""", uuid)
    time.sleep(2)
    handles = t.ff("WebDriver:GetWindowHandles")
    t.ff("WebDriver:SwitchToWindow", {"handle": handles[-1], "focus": True})
    try:
        text = t.ff.js("return document.querySelector('#learned-summary').textContent")
        assert "pages and commands" in text, text
        assert "nextTab" in t.ff.js("return document.querySelector('[name=keyMappings]').value")
    finally:
        t.ff("WebDriver:CloseWindow")
        t.ff("WebDriver:SwitchToWindow", {"handle": handles[0], "focus": True})


def main():
    wanted = sys.argv[1] if len(sys.argv) > 1 else ""
    ext = pathlib.Path(tempfile.mkdtemp(prefix="searcher-ext-"))
    shutil.copytree(ROOT, ext, dirs_exist_ok=True, ignore=shutil.ignore_patterns(".git", "local"))
    (ext / "local").mkdir()
    (ext / "local" / "settings.json").write_text(
        '{"keyMappings": "map J nextTab\\nmap K previousTab", "settingsVersion": "2.4.2",'
        ' "exclusionRules": [{"pattern": "%s/excluded*", "passKeys": ""}],'
        ' "searcherGroups": "t: Test pages\\nt al %s/alpha Alpha page\\nt be %s/beta Beta page'
        '\\nt q %s/gamma?q=%%s Gamma search"}' % (BASE, BASE, BASE, BASE))
    ff = Firefox(prefs={"extensions.openPopupWithoutUserGesture.enabled": False})
    failed = 0
    try:
        ff("Addon:Install", {"path": str(ext), "temporary": True})
        time.sleep(1.5)
        t = Test(ff)
        for name, test in list(globals().items()):
            if not name.startswith("test_") or wanted not in name:
                continue
            try:
                t.fresh()
                test(t)
                print("ok  ", name)
            except Exception as error:
                failed += 1
                print("FAIL", name, "-", error)
                if not isinstance(error, AssertionError):
                    traceback.print_exc()
                try:
                    t.keys("Escape")
                    ff.screenshot(pathlib.Path(tempfile.gettempdir()) / f"searcher-{name}.png")
                except Exception:
                    pass
        errors = ff.chrome("""return Services.console.getMessageArray()
          .filter(m => m instanceof Ci.nsIScriptError && !(m.flags & 1)
            && /moz-extension/.test(m.sourceName + m.message)).map(m => m.message.slice(0, 300))""")
        for e in dict.fromkeys(errors):
            print("console error:", e)
    finally:
        ff.quit()
        shutil.rmtree(ext, ignore_errors=True)
    print("failed:", failed)
    sys.exit(bool(failed))


main()
