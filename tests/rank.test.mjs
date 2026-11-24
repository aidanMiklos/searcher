import test from "node:test";
import assert from "node:assert/strict";
import { Learning } from "../extension/background_scripts/searcher/learning.js";
import * as rank from "../extension/background_scripts/searcher/rank.js";

const DAY = 86400000;
const NOW = 2000 * DAY;
const entry = (kind, url, title, extra = {}) => rank.prepare({ kind, url, title, ...extra });
const history = (url, title, visits = 1, days = 1) =>
  entry("history", url, title, { visits, lastVisit: NOW - days * DAY });
const run = (entries, q, learned = new Learning()) =>
  rank.rank(rank.merge(entries).values(), q, learned.scores(q, NOW), NOW, 10);
const urls = (results) => results.map((r) => r.entry.url);

test("every term must match, in title or address", () => {
  const e = [history("https://wiki.archlinux.org/title/KDE", "KDE - ArchWiki")];
  assert.equal(run(e, "arch kde").length, 1);
  assert.equal(run(e, "arch gnome").length, 0);
});

test("the start of a site's name beats text inside an address", () => {
  const r = run([
    history("https://example.com/redirect?to=news", "Redirect"),
    history("https://news.ycombinator.com/", "Hacker News"),
  ], "news");
  assert.equal(r[0].entry.url, "https://news.ycombinator.com/");
});

test("visits break ties", () => {
  const r = run([
    history("https://a.com/docs", "Docs"),
    history("https://b.com/docs", "Docs", 80),
  ], "docs");
  assert.equal(r[0].entry.url, "https://b.com/docs");
});

test("a learned pick overtakes a better match, after one pick", () => {
  const e = [
    history("https://gist.github.com/", "Gists", 200),
    history("https://gitlab.com/", "GitLab", 2),
  ];
  assert.equal(urls(run(e, "gi"))[0], "https://gist.github.com/");
  const l = new Learning();
  l.record("gi", "https://gitlab.com/", "GitLab", NOW);
  for (const q of ["g", "gi", "git"]) assert.equal(urls(run(e, q, l))[0], "https://gitlab.com/", q);
});

test("learned text finds a page which doesn't contain it, until typing goes on", () => {
  const l = new Learning();
  l.record("mail", "https://proton.me/", "Inbox", NOW);
  const e = [history("https://proton.me/", "Inbox")];
  assert.equal(run(e, "ma", l).length, 1);
  assert.equal(run(e, "mailing lists", l).length, 0);
});

test("one page from several sources is one result", () => {
  const r = run([
    history("https://www.example.com/", "Example", 9),
    entry("bookmark", "http://example.com", "My example"),
    entry("tab", "https://example.com/", "Example", { tabId: 4 }),
  ], "exam");
  assert.equal(r.length, 1);
  assert.equal(r[0].entry.kind, "tab");
  assert.equal(r[0].bookmarked, true);
  assert.ok(r[0].frecency > 0);
  // It's found by what any of them is called, and by what was learned about any address.
  const e = [entry("bookmark", "http://example.com", "Mine"), history("https://example.com/", "Yours")];
  assert.equal(run(e, "mine").length, 1);
  assert.equal(run(e, "yours").length, 1);
  const l = new Learning();
  l.record("zz", "https://example.com/", "", NOW);
  assert.equal(run(e, "zz", l).length, 1);
});

test("accents and case don't matter", () => {
  assert.equal(run([history("https://a.com/", "Café Montréal")], "cafe MONTREAL").length, 1);
});

test("with nothing typed, pages are ranked by use", () => {
  const l = new Learning();
  l.record("x", "https://b.com/", "", NOW);
  const r = run([history("https://a.com/", "A", 50), history("https://b.com/", "B")], "", l);
  assert.equal(urls(r)[0], "https://b.com/");
});

test("plain Enter only trusts likely results", () => {
  const weak = run([history("https://a.com/how-to-tie-a-tie", "Ties")], "how to tie")[0];
  assert.equal(rank.isConfident(weak), false);
  assert.equal(rank.isConfident(run([entry("bookmark", "https://a.com/", "Alpha")], "alp")[0]), true);
  assert.equal(rank.isConfident(undefined), false);
});

test("fast enough for a large history", () => {
  const many = Array.from({ length: 20000 }, (_, i) =>
    history(`https://site${i}.com/some/long/path/${i}`, `Page number ${i} about things`, i % 50));
  const index = rank.merge(many);
  const none = new Map();
  for (const q of ["", "p", "page 19"]) {
    const times = [];
    for (let i = 0; i < 9; i++) {
      const start = performance.now();
      rank.rank(index.values(), q, none, NOW, 10);
      times.push(performance.now() - start);
    }
    const ms = times.sort((a, b) => a - b)[4];
    console.log(`20,000 pages, "${q}": ${ms.toFixed(1)} ms`);
    assert.ok(ms < 60);
  }
});
