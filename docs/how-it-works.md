# How it works

This is how the launcher and focus mode are put together. The [README](../README.md) covers using them.

## The launcher, from key press to result

```
 page (content script)            launcher page (iframe)             background page
 ─────────────────────            ──────────────────────             ───────────────
 Ctrl goes down ───────────────▶ preload ─────────────────────────▶ warm(): index, learning, icons
 Ctrl+Space ───── inject iframe ─▶ show the last results at once
                  (keys typed while
                   it loads are kept)
                                   each keystroke ── query ────────▶ parseQuery → sources → rank
                                   draw rows ◀──────────── rows ──── + address / web-search row
                                   Enter ─────────── picked ───────▶ learning.record → storage
```

1. **[`content_scripts/searcher.js`](../extension/content_scripts/searcher.js)** watches keys in every page. It opens the launcher itself instead of waiting for the browser's command, which comes later. When the shortcut's modifier goes down, it already tells the background page to get ready. Keys typed before the launcher's frame has loaded are kept and passed on.
2. **[`pages/searcher.js`](../extension/pages/searcher.js)** is the launcher's window, an iframe on the extension's own origin. It sends each keystroke to the background page and draws what comes back. It draws the last results at once, so the window is never empty.
3. **[`background_scripts/searcher/searcher.js`](../extension/background_scripts/searcher/searcher.js)** answers queries. `parseQuery` reads a leading `*`, `%`, `^`, `>` or `:`, which narrows the search. Search engine keywords and [groups](../extension/background_scripts/searcher/groups.js) are tried first. Everything else is ranked, then a row for the typed address or a web search is added.
4. **[`sources.js`](../extension/background_scripts/searcher/sources.js)** loads tabs, bookmarks, history (up to 25,000 pages) and commands once. Browser events keep them up to date after that, so nothing is reloaded per keystroke. One page found in several places becomes one entry.
5. **[`rank.js`](../extension/background_scripts/searcher/rank.js)** scores each entry. `prepare` does the expensive part (folding accents, shortening the address) once per entry, not once per keystroke.
6. **[`learning.js`](../extension/background_scripts/searcher/learning.js)** records picks and answers "how much do past picks suggest each page for this text?".

Firefox doesn't allow extensions on some pages (`about:` pages and its PDF viewer). The background page notices that a tab never got the content script and opens the launcher as a popup under the toolbar button instead.

## Ranking

Every entry gets a score made of five parts:

| Part | Up to | Where |
|---|---|---|
| Learned picks for this text | 3 | `learning.js` |
| How well the text matches: the start of a site's name or the title is best, then the start of a word, then inside a word | 1 | `rank.js` |
| How often (on a log scale, full at 300 visits) and how recently the page was visited | 0.6 | `rank.js` |
| Being a bookmark | 0.25 | `rank.js` |
| Being an open tab | 0.15 | `rank.js` |

Every word typed has to match. Otherwise the only way an entry can appear is through learned picks, which is how `mail` can find an inbox whose title doesn't contain the word.

The first row is what <kbd>Enter</kbd> opens. If the top result isn't a confident guess (`rank.isConfident`), a web search goes first instead, so a fresh query never opens a random page.

## Learning

The store maps each page to the texts that led to it: `url → { title, texts: text → { weight, time } }`.

- **A pick** adds 1 to the weight of the text and page pair.
- **Decay:** weights halve every 30 days, computed when they're read (`weight × 0.5^(age / 30 days)`), so nothing has to run in the background.
- **Similar texts count too.** A pick made with `git` partly counts when `gi` is typed (from 0.35, rising to 1 as the texts get closer). A pick made with `gi` counts less when `gith` is typed. So one pick helps every prefix you're likely to type next time.
- **Size limit:** the 2,000 strongest pairs are kept.
- **Private windows** never record anything. <kbd>Shift</kbd>+<kbd>Delete</kbd> forgets a page.

`learning.js`, `rank.js` and `groups.js` have no browser dependencies. That is why [`tests/*.test.mjs`](../tests) can test them directly with Node's built-in test runner.

## Speed

On a copy of a 16,000-page history, results show about 10 ms after the shortcut. Four things make that possible:

- The background page is kept from being unloaded (Firefox unloads it after 30 idle seconds, and reloading everything takes about a third of a second).
- The page opens the launcher itself, without a round trip through the browser.
- Loading starts when the modifier key goes down.
- Sources are indexed once and updated by events, and ranking works on prepared entries.

## Focus mode

Focus mode shows the text of a page full screen. The text comes from an untrusted page and is shown in a page with the extension's privileges, so:

1. [`focus_extract.js`](../extension/content_scripts/focus_extract.js) runs in the page, after Readability. It walks the article and returns **plain data**: tag names, text and a few attributes, never HTML. Navigation, forms, scripts and the like are dropped.
2. [`pages/focus.js`](../extension/pages/focus.js) rebuilds that data from a fixed list of HTML and MathML elements, with `createElement`. No HTML from the page is ever parsed in the extension's page.

It picks the selection if there is one, otherwise the article. If a frame has more text than the page, it uses that frame. It starts where you were reading and scrolls the page back to where you stopped.

## Testing

| | What | How |
|---|---|---|
| `npm test` | Ranking, learning, groups | Node's test runner, no packages |
| `python3 tests/e2e.py` | The whole extension: opening, learning, forgetting, popups on restricted pages and PDFs, groups, focus mode on hostile pages, and that web pages can't use the launcher | A real Firefox with a throwaway profile, driven over Marionette by [`tests/marionette.py`](../tests/marionette.py), a small client written for this. A local HTTP server serves the test pages. |

Neither one touches your own Firefox profile.

## Code layout

```
extension/
  manifest.json
  background_scripts/
    searcher/          the launcher's search: searcher.js, sources.js, rank.js, learning.js, groups.js
    focus/             focus mode: full screen and tab switches
    …                  Vimium's background (commands, tabs, marks, exclusions)
  content_scripts/
    searcher.js        puts the launcher in a page
    focus_*.js         finds and extracts the text for focus mode
    …                  Vimium's page keys, link hints, find, visual mode
  pages/
    searcher.*         the launcher's window
    focus.*            focus mode's page
    setup.*            first-run setup
    options.*          options (Vimium's, plus groups and learned picks)
  lib/                 Vimium's shared utilities
  vendor/              Readability 0.6.0, unchanged
  local/               optional starting settings and learned picks (not in git)
tests/                 unit tests (Node) and end-to-end tests (Python and Firefox)
tools/                 import-firefox.py: copies what Firefox's address bar has learned
                       screenshots.py: retakes docs/screenshots/ in a throwaway Firefox
install.sh             links the extension into Firefox's system folder
```
