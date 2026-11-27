import test from "node:test";
import assert from "node:assert/strict";
import { Learning } from "../extension/background_scripts/searcher/learning.js";
import * as groups from "../extension/background_scripts/searcher/groups.js";

const NOW = 2000 * 86400000;
const CONFIG = `
# comment
c git http://localhost:7070/apps/notes/#git-cheat-sheet Git cheat sheet
c: Cheat sheets
c github https://github.com/ GitHub
c pg http://localhost:7070/apps/notes/#postgresql-cheat-sheet PostgreSQL cheat sheet
c pgdocs https://www.postgresql.org/search/?q=%s PostgreSQL docs
`;
const c = () => groups.parse(CONFIG).groups.get("c");
const run = (text, learned = new Learning()) =>
  groups.results(c(), text, learned.scores(text, NOW), NOW);
const titles = (rows) => rows.map((r) => r.title);

test("parses groups and pages, in any order", () => {
  const { groups: g, errors } = groups.parse(CONFIG);
  assert.deepEqual(errors, []);
  assert.equal(g.get("c").name, "Cheat sheets");
  assert.deepEqual(g.get("c").pages.map((p) => p.tag), ["git", "github", "pg", "pgdocs"]);
});

test("reports pages without a group, without an address, and twice", () => {
  const { errors } = groups.parse("c: C\nx a http://a/\nc b\nc d http://d/\nc d http://e/\nc e nope");
  assert.equal(errors.length, 4);
});

test("nothing typed lists the group in order", () => {
  assert.deepEqual(titles(run("")), ["Git cheat sheet", "GitHub", "PostgreSQL cheat sheet", "PostgreSQL docs"]);
});

test("a page's own word comes first", () => {
  assert.equal(run("git")[0].title, "Git cheat sheet");
  assert.equal(run("git")[1].title, "GitHub");
  assert.equal(run("pg")[0].title, "PostgreSQL cheat sheet");
});

test("part of a word or title finds pages", () => {
  assert.deepEqual(titles(run("postgres")).sort(), ["PostgreSQL cheat sheet", "PostgreSQL docs"]);
  assert.deepEqual(titles(run("hub")), ["GitHub"]);
});

test("a page with %s searches what follows its word", () => {
  const [row, ...rest] = run("pgdocs window functions");
  assert.equal(row.url, "https://www.postgresql.org/search/?q=window+functions");
  assert.equal(row.search, true);
  assert.equal(rest.length, 0);
});

test("learned picks lift a page", () => {
  const learned = new Learning();
  learned.record("p", "https://www.postgresql.org/search/?q=%s", "PostgreSQL docs", NOW);
  learned.record("p", "https://www.postgresql.org/search/?q=%s", "PostgreSQL docs", NOW);
  assert.equal(run("p", learned)[0].title, "PostgreSQL docs");
});
