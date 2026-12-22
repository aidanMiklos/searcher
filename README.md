# Searcher

A Firefox extension in three parts:

- **A launcher.** Press <kbd>Ctrl</kbd>+<kbd>Space</kbd> anywhere and type. It searches open tabs, bookmarks and history, and learns which page you mean by what you type.
- **Vim-style keys** for pages and tabs. These are [Vimium](https://github.com/philc/vimium)'s, whose page engine is included here under its MIT licence.
- **Focus mode.** Press `zf` or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> for just the text of a page, full screen.

It's made for Arch Linux's Firefox, where it installs permanently without being signed.

![The launcher open over a page, with "arch" typed: a bookmark first, then a web search row, then pages from history](docs/screenshots/launcher.png)

## About this project

I wanted one key that takes me to any page I've been to, by the few letters I'd naturally type for it, and keeps getting better at guessing. Firefox's address bar does some of this, but slowly and in a way I can't change. So I took Vimium's page engine and wrote a new launcher, ranking and learning system, focus mode and installer around it.

**What I wrote:**

- **A launcher that learns.** It remembers what you typed and what you chose. A pick also counts for shorter and longer versions of the same text, and counts fade with a 30-day half-life ([how it learns](#how-it-learns)).
- **Ranking** that combines learned picks, how well the text matches, how often and how recently a page is visited, and whether it's a bookmark or an open tab. All of this is pure JavaScript with no browser dependencies, so it's unit tested in Node.
- **Speed:** about 10 ms from the shortcut to results, on a 16,000-page history ([what makes it fast](#what-makes-it-fast)).
- **Focus mode,** which shows a page's text full screen without ever parsing the page's HTML with the extension's privileges ([details](#focus-mode)).
- **Groups, a setup page, the installer, and an importer** for what Firefox's address bar has already learned.
- **Tests:** unit tests for ranking, learning and groups, plus an end-to-end suite of over 40 tests that drives a real Firefox over Marionette with a throwaway profile.

**What I didn't write:** the page keys (`j`, `k`, `f` and the rest) are [Vimium](https://github.com/philc/vimium) 2.4.2, with small changes. Article extraction is Mozilla's [Readability](https://github.com/mozilla/readability). See [Credits](#credits).

**Built with:** JavaScript (ES modules, Manifest V3, Firefox WebExtension APIs), with no build step and no dependencies. Python for the end-to-end tests and the importer, Bash for the installer.

How the parts fit together: [docs/how-it-works.md](docs/how-it-works.md).

- [Install](#install)
- [The launcher](#the-launcher)
- [How it learns](#how-it-learns)
- [Keys](#keys)
- [Focus mode](#focus-mode)
- [Options](#options)
- [Changing the code](#changing-the-code)
- [Coming from Vimium](#coming-from-vimium)
- [Privacy](#privacy)
- [Limits](#limits)
- [Credits](#credits)

## Install

```bash
git clone https://github.com/aidanMiklos/searcher ~/Projects/searcher
cd ~/Projects/searcher
./install.sh                  # or: ./install.sh --remove-vimium
```

1. The script asks for your password, to make one link in `/usr/lib/firefox/browser/extensions`.
2. **Quit Firefox with <kbd>Ctrl</kbd>+<kbd>Q</kbd> and start it again, twice.** It may find the extension on the first start and run it only from the second. Closing a window isn't enough while another is open, on any virtual desktop.
3. A setup page opens. Click **Allow on all sites**, confirm, and reload pages that are already open.

If Firefox shows it as disabled, turn it on in `about:addons`.

`./install.sh --uninstall` removes the link. Don't move the folder without running `install.sh` again.

### Why this needs no signature

Mozilla's own Firefox runs only extensions signed by Mozilla, so every change needs a new signature. Arch builds Firefox with `--allow-addon-sideload` and `--with-unsigned-addon-scopes=app,system`. That lifts the requirement for extensions in Firefox's own folder and in the system one, though not for those in a profile. The link in the former survives Firefox updates, because it doesn't belong to the package.

Anyone who can write to this folder can change code that can read your history, so keep it writable only by you.

### Starting with what Firefox already knows

Firefox's address bar keeps a small table of what you typed to reach each page. Extensions can't read it, but a script can copy it:

```bash
tools/import-firefox.py ~/.config/mozilla/firefox/<profile>
```

It writes `extension/local/learned.json`. On its first run the extension reads that file, and `extension/local/settings.json` if there is one (the same format as a backup from the options page). After the first run, import the file in the options instead. `extension/local/` is not in git.

## The launcher

| Opens with | |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>Space</kbd> | Anywhere, also while typing in a page and on sites where the other keys are off. Press it again to close. |
| The toolbar button | The same |
| `o` / `O` | The same, from the page keys; `O` opens the result in a new tab |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>B</kbd> | Bookmarks only, anywhere (also `gb`, and `b` / `B` from the page keys) |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Y</kbd> | Search YouTube, anywhere (also `gy`) |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>W</kbd> | Search Wikipedia, anywhere (also `gw`) |
| `T` | Open tabs only, most recent first |
| `:` | Commands: everything the keys can do, by name |
| `ge` / `gE` | Edit the current address |

To change the shortcuts: `about:addons` → gear → *Manage Extension Shortcuts*. A shortcut for tabs only can be set there too.

The shortcuts with <kbd>Ctrl</kbd> work everywhere, PDFs included. The others (`gb`, `gy`, `gw` and the rest) are page keys, which Firefox doesn't allow in some pages.

Firefox doesn't allow extensions in some pages (`about:`, addons.mozilla.org, and so on). The same goes for its PDF viewer. There the launcher opens as a popup under the toolbar button.

### What you can type

| Type | To get |
|---|---|
| `arch kde` | Tabs, bookmarks and history where every word matches, in the title or address |
| `* recipes` | Bookmarks only |
| `% mail` | Open tabs only |
| `^ news` | History only |
| `> pin` or `:pin` | Commands only |
| `example.org` | That address |
| `w alan turing` | A search engine with the keyword `w`, Wikipedia (set them in the options) |
| `y lofi` | YouTube |
| `c git` | The page `git` in the group `c` (set them in the options, see [Adding your own pages](#adding-your-own-pages)) |
| Anything else | A web search, with your default engine |

Nothing typed shows your most used pages.

The first row is what <kbd>Enter</kbd> opens. If no result is a likely guess, that row is the web search.

### Keys in the launcher

| Key | |
|---|---|
| <kbd>↓</kbd> <kbd>↑</kbd>, <kbd>Tab</kbd> <kbd>Shift</kbd>+<kbd>Tab</kbd>, <kbd>Ctrl</kbd>+<kbd>j</kbd>/<kbd>k</kbd> or <kbd>n</kbd>/<kbd>p</kbd> | Move |
| <kbd>Page Up</kbd> <kbd>Page Down</kbd> | First, last |
| <kbd>Enter</kbd> | Open; for an open tab, switch to it |
| <kbd>Shift</kbd>+<kbd>Enter</kbd>, <kbd>Alt</kbd>+<kbd>Enter</kbd>, middle click | Open in a new tab |
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | Put the address in the input, to edit it |
| <kbd>Shift</kbd>+<kbd>Delete</kbd> | Forget: what was learned about this page and, for a *History* row, **its browser history too** |
| <kbd>Backspace</kbd> at the start | Leave a search engine |
| <kbd>Esc</kbd>, <kbd>Ctrl</kbd>+<kbd>[</kbd> | Close |

### Adding your own pages

There are three ways, from least to most set up.

**1. Bookmark it.** Bookmarks made the usual way in Firefox (<kbd>Ctrl</kbd>+<kbd>D</kbd> or the star) are in the launcher straight away, and rank a little higher than history. `* ` searches bookmarks only, and so does <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>B</kbd>.

**2. Give it a word in a group.** For pages you want by a short word of your own, such as cheat sheets or a reading list:

1. Open the options: `about:addons` → Searcher → *Options*, or the link at the bottom of the `?` dialog.
2. Under **Groups**, write a line for the group (its word, a colon, its name) and a line for each page (the group's word, the page's word, the address, a title):

   ```
   c: Cheat sheets
   c git https://git-scm.com/docs Git reference
   c pgdocs https://www.postgresql.org/search/?q=%s PostgreSQL docs
   ```

3. Click **Save changes** at the bottom, or press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>.

**3. Add a search engine,** to search a site from anywhere. Under **Custom search engines**, `aw: https://wiki.archlinux.org/index.php?search=%s ArchWiki` makes `aw pacman` search the ArchWiki. `%s` is where the typed words go.

![The options page: custom search engines with keywords w, y, gh and aw, and groups for cheat sheets and a reading list](docs/screenshots/options-groups.png)

Then in the launcher, `c ` shows the group:

![The launcher with "c" and a space typed: a "Cheat sheets" label in the input, and the group's four pages listed](docs/screenshots/launcher-group.png)

#### How groups behave

- `c` and a space searches only that group. Nothing more typed lists all of it.
- `c git` puts that page first. The rest of the group still matches by word and title.
- With `%s` in the address, what follows the page's word is searched: `c pgdocs window functions`.
- If you run [homebase](https://github.com/aidanMiklos/homebase), an **Add homebase cheat sheets** button appears there. It fills in your sheets (from `localhost:7070`) under `c`, or under a group already named *Cheat sheets*. Click it again after adding a sheet; existing lines are kept. Without homebase running, the button isn't shown.
- Picks are learned as for any page.

For a search from anywhere, a search engine is the same thing: `s: https://www.google.com/search?q=%s` under **Custom search engines** makes `s anything` a search. A search engine's keyword wins over a group with the same word, and the options say so.

## How it learns

Choosing a result records the text you had typed and the page you chose.

- Type `gi`, choose GitHub, and GitHub rises for `g`, `gi` and `git`. The closer the text, the stronger the effect.
- It also works for text the page doesn't contain. Choose your inbox after typing `mail` and `ma` finds it.
- Every pick counts for one, and counts halve every 30 days. New habits overtake old ones.
- The 2,000 strongest pairs of text and page are kept.

A result's score adds up:

| Part | Up to |
|---|---|
| Learned picks | 3 |
| How well the text matches (start of a site's name or title, then start of a word, then inside one) | 1 |
| How often and how recently the page is visited | 0.6 |
| Being a bookmark | 0.25 |
| Being an open tab | 0.15 |

One page found in several places is one row. The numbers are at the top of [`learning.js`](extension/background_scripts/searcher/learning.js) and in [`rank.js`](extension/background_scripts/searcher/rank.js).

## What makes it fast

On a copy of a 16,000-page history, results show about 10 ms after the shortcut.

- **The background page stays awake.** Firefox unloads one after 30 idle seconds, and then the first search has to load everything again (a third of a second). A harmless call every 20 seconds prevents that, at the cost of keeping the history in memory.
- **The page opens the launcher itself.** It gets the shortcut before the browser does, so nothing waits for the background page. Where that isn't possible, the browser's own shortcut does it.
- **It loads when <kbd>Ctrl</kbd> goes down**, before the rest of the shortcut. (Or whichever modifier the shortcut has.)
- **The last results are drawn at once**, then brought up to date.
- **Bookmarks and history are merged once** and then kept up to date, not on every keystroke.

## Keys

![Link hints: yellow letter labels on each link of a page](docs/screenshots/link-hints.png)

`?` shows these in the browser, with your own mappings. Most take a count: `5j`, `3x`.

**Moving**

| Key | |
|---|---|
| `j` `k` `h` `l` | Scroll down, up, left, right (also `Ctrl+e`, `Ctrl+y`) |
| `d` `u` | Half a page down, up |
| `gg` `G` | Top, bottom |
| `zH` `zL` | All the way left, right |
| `[[` `]]` | Follow the "previous" or "next" link |
| `gu` `gU` | Up one level in the address, to its root |
| `gf` `gF` | Next frame, main frame |
| `` m `` then a letter, `` ` `` then a letter | Set a mark, go to it (capital letters work across tabs) |

**Links and text**

| Key | |
|---|---|
| `f` `F` | Label the links; type a label to open it here, in a new tab |
| `Alt+f` | Open several links in new tabs |
| `yf` `yy` | Copy a link's address, this page's address |
| `p` `P` | Open the copied address here, in a new tab |
| `/` `n` `N` | Find, next, previous |
| `*` `#` | Find the selected text forwards, backwards |
| `v` `V` | Visual mode, by line: select with Vim motions, `y` copies |
| `gi` | Focus the first text field |
| `i` | Insert mode: all keys go to the page until `Esc` |
| `zf` | [Focus mode](#focus-mode) |

**Tabs and history**

| Key | |
|---|---|
| `t` `x` `X` `yt` | New, close, reopen, duplicate |
| `J` `K`, `gT` `gt` | Previous, next |
| `g0` `g$` `^` | First, last, last visited |
| `<<` `>>` `W` | Move left, right, to a new window |
| `Alt+p` `Alt+m` | Pin, mute |
| `H` `L` | Back, forward |
| `r` `R` | Reload, without the cache |
| `zi` `zo` `z0` | Zoom in, out, reset |
| `gs` | View source |
| `:read` | JavaScript off in this tab, or back on. It reloads the page and stays off through reloads and links until you turn it on again or close the tab; the toolbar button shows **JS** meanwhile. The page's `<noscript>` parts are shown. |

## Focus mode

![Focus mode: an article's text alone, full screen, with a bar of keys at the bottom](docs/screenshots/focus-mode.png)

| Key | |
|---|---|
| `zf` | Open or close |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> | The same, also while typing and on sites where the other keys are off |
| <kbd>Esc</kbd> `q` | Close |
| `+` `-` | Text size |
| `w` | Width: 45, 65, 85 or 110 characters |
| `c` | Colours: as the system, light, sepia, dark |
| `I` | Images, which are off at first |

All the other keys work in the text too: scrolling, `/` to find, `v` to select, `f` for links, `m` for marks, and the launcher. Size, width, colours and images are remembered.

- **What it shows:** the selected text, if there is a selection. Otherwise the article, found by [Readability](https://github.com/mozilla/readability), the code behind Firefox's own Reader View. On pages which aren't articles, it's the main part without menus, buttons and forms. If a frame in the page has more text than the page, as on many course sites, it's that frame's.
- **Kept:** headings, lists, tables, code, quotes, links and formulas (MathML, KaTeX, Wikipedia's, and images marked as formulas).
- **It starts where you were**, and closing it scrolls the page to where you got to.
- **The window** becomes full screen, and returns to its previous size when you close it, follow a link or close the tab. While you look at another tab, it isn't full screen. <kbd>F11</kbd> leaves full screen but keeps the text.

It doesn't work where extensions can't run (`about:` pages, the PDF viewer), or where text is drawn as a picture (Google Docs). The toolbar button then shows a ✕.

Pages are untrusted, and this one has the extension's privileges. So the text arrives as plain data, and is rebuilt from a fixed list of elements and attributes; no HTML from the page is ever parsed.

## Options

`about:addons` → Searcher → Options, or the link in the `?` dialog.

- **Excluded URLs and keys** turn the page keys off on a site, wholly or for some keys. The launcher still works there. Gmail is excluded by default. The toolbar icon is grey on excluded sites.
- **Custom key mappings**: `map J nextTab`, `unmap x`, `unmapAll`. The page links to a list of all commands.
- **Custom search engines** for keywords.
- **What it has learned**: export, import, or forget everything.
- **Advanced**: scrolling, link hint characters and style, find mode, and more.
- **Backup and restore**, which also reads Vimium's backups.

## Changing the code

There is no build step. Edit the files in `extension/`, then quit Firefox (<kbd>Ctrl</kbd>+<kbd>Q</kbd>) and start it again.

After changing `manifest.json`, or adding or removing files directly beside it, also run `./install.sh --match-times`. Firefox compares that file's modified time with the folder's, and reloads the extension at every start if they differ. Nothing breaks, but it is wasteful.

| Folder | |
|---|---|
| `extension/background_scripts/searcher/` | The launcher's search: `learning.js`, `rank.js`, `sources.js`, `searcher.js` |
| `extension/pages/searcher.*` | Its window |
| `extension/content_scripts/searcher.js` | Puts the window in a page, and keeps what is typed while it loads |
| `extension/background_scripts/focus/`, `extension/content_scripts/focus_*.js`, `extension/pages/focus.*` | Focus mode: full screen; finding and showing the text; its page |
| `extension/vendor/` | Readability 0.6.0, unchanged |
| `extension/pages/setup.*`, `learned_section.js` | The setup page; the learned section of the options |
| Everything else in `extension/` | Vimium's page engine, with small changes |
| `tests/`, `tools/`, `install.sh` | `tools/screenshots.py` retakes the screenshots in `docs/screenshots/` |
| `docs/how-it-works.md` | How the launcher, ranking, learning and focus mode work |

```bash
npm test               # ranking and learning, in Node
python3 tests/e2e.py   # the whole extension, in a real Firefox with a throwaway profile
```

Both use only what Node, Python and Firefox come with. Neither touches your own profile.

## Coming from Vimium

The base is Vimium 2.4.2 (commit `4046615`). Remove Vimium first, or both will act on every key. `./install.sh --remove-vimium` moves it out of your profiles into `~/.local/share/searcher/removed`.

- The Vomnibar is replaced by the launcher. Mappings such as `map z Vomnibar.activate` still work.
- The first result is selected as you type.
- Left out: Vimium's new tab page, its update notices, its toolbar popup (use the options for excluded sites), and Chrome support.
- Fixed for Firefox: bookmarklets opened from the launcher. The check that allows them recognised only Chrome's extension pages.

## Privacy

- What it learns stays in Firefox's storage for this extension, on this computer. Settings are in Firefox's synced storage, as Vimium's were.
- Focus mode loads a page's formula images, and its other images if you turn them on.
- It makes no other network requests, with one exception kept from Vimium: after a search engine's keyword, it asks some engines (Wikipedia, Google and others) for suggestions.
- Nothing is learned in private windows.
- Web pages can't read the launcher: its requests are accepted only from its own page, and embedding that page shows nothing.

## Limits

- The page keys don't work where Firefox forbids extensions, such as `about:` pages and the PDF viewer.
- Read mode (`:read`) works on `http` and `https` pages, not `file:` ones. It blocks the page's scripts with a Content-Security-Policy header, and Firefox doesn't show extensions pages that a site's service worker answers from its cache. Turning it on skips the service worker, but later links in that tab on such a site can still run scripts; `R` (reload without the cache) fixes that page.
- Site icons appear for sites seen while the extension runs. Extensions can't ask Firefox for others.
- Mozilla's Firefox on other systems needs a signed copy, or Developer Edition with `xpinstall.signatures.required` set to `false`.
- If Arch ever drops its build flags, Firefox will disable the extension. `about:buildconfig` should list `--with-unsigned-addon-scopes=app,system`.

## Credits

Readability is by Mozilla and Arc90, under the [Apache 2.0 licence](extension/vendor/Readability-LICENSE.md).

Vimium is by Phil Crosby, Ilya Sukhar and [many others](CREDITS-VIMIUM), under the [MIT licence](LICENSE-VIMIUM.txt).
