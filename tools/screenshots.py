#!/usr/bin/env python3
"""Takes the README's screenshots in a throwaway Firefox with made-up history and bookmarks.

Run: python3 tools/screenshots.py [name]   (writes docs/screenshots/*.png)

Nothing from your own profile is used. Pages on *.example are served from here, through a proxy
setting, so no real site is visited.
"""
import http.server
import pathlib
import shutil
import sys
import tempfile
import threading
import time
import json

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests"))
from marionette import Firefox  # noqa: E402

OUT = ROOT / "docs" / "screenshots"
WIDTH, HEIGHT = 1280, 800

ARTICLE = """<!doctype html><meta charset=utf-8><title>%(title)s</title>
<style>
  body { margin: 0; font: 17px/1.6 Georgia, serif; color: #222; background: #fff; }
  nav { background: #1d3557; color: #fff; padding: 14px 40px; font: 15px system-ui, sans-serif; }
  nav a { color: #fff; margin-right: 22px; text-decoration: none; }
  main { max-width: 720px; margin: 40px auto; padding: 0 20px; }
  h1 { font-size: 34px; line-height: 1.2; }
  aside { position: fixed; right: 30px; top: 90px; width: 180px; font: 13px system-ui;
          background: #f1f1f1; padding: 12px; }
  a { color: #1d6fb8; }
</style>
<nav><a href=/>Home</a><a href=/archive>Archive</a><a href=/about>About</a><a href=/rss>RSS</a></nav>
<aside>Subscribe for more notes like this. <a href=/subscribe>Sign up</a></aside>
<main><article><h1>%(title)s</h1>%(body)s</article></main>"""

BODY = """
<p><em>Notes from setting up a new laptop, mostly so I can do it faster next time.</em></p>
<p>The <a href=/install>installation guide</a> covers the base system well. What it leaves to you
is everything after the first boot: a desktop, fonts, a browser, and the dozens of small choices
that make a computer feel like yours. These are the ones I make every time.</p>
<h2>Packages first</h2>
<p>Before anything else, enable parallel downloads in <code>/etc/pacman.conf</code> and pick a
fast mirror with <code>reflector</code>. A full desktop is a few gigabytes, and this halves the
wait. Then install the desktop, a display manager and a terminal, and reboot into something with
windows.</p>
<h2>The browser</h2>
<p>Arch's Firefox is built with options that let extensions in its own folder run without a
signature from Mozilla. That makes it a good place to run extensions you write yourself: there is
no upload, no review and no waiting, and an update to Firefox doesn't remove them.</p>
<p>The address bar is where most of my time in a browser starts. It remembers what you type to
reach each page, and over a few weeks it learns that <code>gi</code> means GitHub and
<code>ma</code> means mail. A launcher can do the same thing, faster, and for tabs, bookmarks and
commands at once.</p>
<h2>Fonts and the rest</h2>
<p>Install a font with good coverage, such as Noto, so pages in other scripts don't show boxes.
Turn on the firewall, set up automatic snapshots of the root partition, and write down what you
changed, because in a year you won't remember.</p>
""" + "".join(f"<p>{'More notes follow, on the parts that took longest the first time. ' * 6}</p>"
              for _ in range(4))

PAGES = {
    "reading.example/arch-notes": ARTICLE % {"title": "Notes on setting up Arch", "body": BODY},
    "reading.example/": ARTICLE % {"title": "Reading", "body": "<p>Latest notes.</p>"},
}

# Made-up history: url, title, visits, days since the last visit.
HISTORY = [
    ("https://github.com/", "GitHub", 120, 0),
    ("https://github.com/aidanMiklos/searcher", "aidanMiklos/searcher: A Firefox keyboard launcher", 25, 1),
    ("https://wiki.archlinux.org/title/Firefox", "Firefox - ArchWiki", 18, 2),
    ("https://wiki.archlinux.org/title/Pacman", "pacman - ArchWiki", 30, 1),
    ("https://wiki.archlinux.org/title/KDE", "KDE - ArchWiki", 9, 6),
    ("https://wiki.archlinux.org/title/Reflector", "Reflector - ArchWiki", 4, 12),
    ("https://archlinux.org/packages/extra/x86_64/firefox/", "Arch Linux - firefox (x86_64)", 6, 3),
    ("https://bbs.archlinux.org/", "Arch Linux Forums", 7, 9),
    ("https://www.reddit.com/r/archlinux/", "Arch Linux - Reddit", 5, 4),
    ("https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions",
     "Browser extensions - Mozilla | MDN", 40, 1),
    ("https://developer.mozilla.org/en-US/docs/Web/JavaScript", "JavaScript | MDN", 22, 2),
    ("https://en.wikipedia.org/wiki/Alan_Turing", "Alan Turing - Wikipedia", 3, 20),
    ("https://news.ycombinator.com/", "Hacker News", 60, 0),
    ("https://www.youtube.com/", "YouTube", 80, 0),
    ("https://mail.google.com/mail/u/0/#inbox", "Inbox", 150, 0),
]

BOOKMARKS = [
    ("https://wiki.archlinux.org/title/Installation_guide", "Installation guide - ArchWiki"),
    ("https://archlinux.org/news/", "Arch Linux - News"),
    ("https://developer.mozilla.org/en-US/", "MDN Web Docs"),
]

SEARCH_ENGINES = """\
w: https://www.wikipedia.org/w/index.php?title=Special:Search&search=%s Wikipedia
y: https://www.youtube.com/results?search_query=%s YouTube
gh: https://github.com/search?q=%s GitHub
aw: https://wiki.archlinux.org/index.php?search=%s ArchWiki"""

GROUPS = """\
c: Cheat sheets
c git https://git-scm.com/docs Git reference
c regex https://regex101.com/ Regex tester
c vim https://vimhelp.org/ Vim help
c pgdocs https://www.postgresql.org/search/?q=%s PostgreSQL docs

r: Reading list
r arch http://reading.example/arch-notes Notes on setting up Arch"""


class Proxy(http.server.BaseHTTPRequestHandler):
    """Firefox sends every http request here, with the whole address as the path."""
    def do_GET(self):
        key = self.path.split("://", 1)[-1].split("?")[0]
        body = PAGES.get(key, "").encode()
        self.send_response(200 if body else 404)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


TIP = """
const [keys] = args;
const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
tip.beginInputTransactionForTests(window);
const CODES = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, ArrowDown: 40, " ": 32, Control: 17,
  Shift: 16, Alt: 18 };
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
  await new Promise((r) => window.setTimeout(r, 25));
}
"""

SEED = """
const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
const [history, bookmarks] = args;
const DAY = 86400000;
await PlacesUtils.history.insertMany(history.map(([url, title, visits, days]) => ({
  url, title,
  visits: Array.from({ length: visits }, (_, i) =>
    ({ date: new Date(Date.now() - (days + i * 0.7) * DAY), transition: 1 })),
})));
for (const [url, title] of bookmarks) {
  await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.toolbarGuid, url, title });
}
"""

SHOWING = """return [...document.documentElement.children].some(e => e.shadowRoot?.querySelector(
  'iframe.' + args[0] + '.vimium-ui-component-visible'))"""


class Shots:
    def __init__(self, ff):
        self.ff = ff

    def keys(self, *keys):
        self.ff.chrome(TIP, list(keys))

    def type(self, text):
        self.keys(*text)

    def wait(self, condition, seconds=8):
        end = time.time() + seconds
        while time.time() < end:
            try:
                if condition():
                    return
            except RuntimeError:
                pass
            time.sleep(0.1)
        raise RuntimeError("timed out")

    def showing(self, frame="searcher-frame"):
        return self.ff.js(SHOWING, frame)

    def go(self, url):
        self.ff.go(url)
        time.sleep(0.8)

    def window(self, name):
        """The whole browser window, toolbar included."""
        self.ff.context("chrome")
        try:
            # Without the stripes Firefox puts in the address bar while it's remote controlled.
            self.ff.js('document.documentElement.removeAttribute("remotecontrol")')
            time.sleep(0.2)
            self.ff.screenshot(OUT / f"{name}.png")
        finally:
            self.ff.context("content")
        print("wrote", OUT / f"{name}.png")

    def open_launcher(self, text=""):
        self.keys("Control+Space")
        self.wait(self.showing)
        time.sleep(0.5)
        if text:
            self.type(text)
        time.sleep(0.8)

    def close(self, frame="searcher-frame"):
        self.keys("Escape")
        self.wait(lambda: not self.showing(frame))


def shot_launcher(s):
    s.go("http://reading.example/arch-notes")
    s.open_launcher("arch")
    s.window("launcher")
    s.close()


def shot_group(s):
    s.go("http://reading.example/arch-notes")
    s.open_launcher("c ")
    s.window("launcher-group")
    s.close()


def shot_options(s, uuid):
    s.ff.chrome("""gBrowser.selectedTab = gBrowser.addTab("moz-extension://" + args[0] +
      "/pages/options.html", { triggeringPrincipal:
        Services.scriptSecurityManager.getSystemPrincipal() });""", uuid)
    time.sleep(1.5)
    handles = s.ff("WebDriver:GetWindowHandles")
    s.ff("WebDriver:SwitchToWindow", {"handle": handles[-1], "focus": True})
    try:
        # The page scrolled to "Custom search engines", with both text boxes tall enough to show
        # everything in them.
        s.ff.js("""
          for (const name of ["searchEngines", "searcherGroups"]) {
            const t = document.querySelector(`[name=${name}]`);
            t.style.height = (t.scrollHeight + 6) + "px";
          }
          const h = [...document.querySelectorAll("h2")]
            .find((e) => e.textContent === "Custom search engines");
          scrollTo(0, h.getBoundingClientRect().top + scrollY - 24);""")
        time.sleep(0.4)
        s.ff.screenshot(OUT / "options-groups.png")
        print("wrote", OUT / "options-groups.png")
    finally:
        s.ff("WebDriver:CloseWindow")
        s.ff("WebDriver:SwitchToWindow", {"handle": handles[0], "focus": True})


def shot_focus(s):
    s.go("http://reading.example/arch-notes")
    s.keys("z", "f")
    s.wait(lambda: s.showing("focus-mode-frame"))
    time.sleep(1.2)
    s.window("focus-mode")
    s.close("focus-mode-frame")


def shot_hints(s):
    s.go("http://reading.example/arch-notes")
    s.keys("f")
    time.sleep(0.8)
    s.window("link-hints")
    s.keys("Escape")


def main():
    wanted = sys.argv[1] if len(sys.argv) > 1 else ""
    OUT.mkdir(parents=True, exist_ok=True)
    proxy = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Proxy)
    threading.Thread(target=proxy.serve_forever, daemon=True).start()

    ext = pathlib.Path(tempfile.mkdtemp(prefix="searcher-shots-"))
    shutil.copytree(ROOT / "extension", ext, dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns(".git", "local"))
    (ext / "local").mkdir()
    (ext / "local" / "settings.json").write_text(json.dumps({
        "settingsVersion": "2.4.2", "searchEngines": SEARCH_ENGINES, "searcherGroups": GROUPS,
        "exclusionRules": []}))

    ff = Firefox(prefs={
        "network.proxy.type": 1, "network.proxy.http": "127.0.0.1",
        "network.proxy.http_port": proxy.server_port, "network.proxy.no_proxies_on": "",
        "network.proxy.allow_hijacking_localhost": True,
        "dom.security.https_first": False, "dom.security.https_only_mode": False,
        "layout.css.prefers-color-scheme.content-override": 1, "ui.systemUsesDarkTheme": 0,
        "browser.theme.toolbar-theme": 1, "browser.theme.content-theme": 1,
        "extensions.activeThemeID": "firefox-compact-light@mozilla.org",
        "browser.toolbars.bookmarks.visibility": "never",
        "security.insecure_connection_text.enabled": False,
    })
    try:
        ff("WebDriver:SetWindowRect", {"width": WIDTH, "height": HEIGHT})
        ff.chrome(SEED, HISTORY, BOOKMARKS)
        ff("Addon:Install", {"path": str(ext), "temporary": True})
        time.sleep(2)
        uuid = ff.chrome("""return WebExtensionPolicy.getByID("searcher@local").mozExtensionHostname""")
        s = Shots(ff)
        # An open tab, so that tabs show among the results.
        ff.chrome("""gBrowser.addTab("http://reading.example/", { triggeringPrincipal:
          Services.scriptSecurityManager.getSystemPrincipal() });""")
        for name, shot in [("launcher", shot_launcher), ("group", shot_group),
                           ("options", lambda s: shot_options(s, uuid)), ("focus", shot_focus),
                           ("hints", shot_hints)]:
            if wanted in name:
                shot(s)
    finally:
        ff.quit()
        shutil.rmtree(ext, ignore_errors=True)


main()
