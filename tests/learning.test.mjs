import test from "node:test";
import assert from "node:assert/strict";
import { Learning, MAX_PAIRS, similarity } from "../extension/background_scripts/searcher/learning.js";

const DAY = 86400000;
const NOW = 2000 * DAY;

test("a pick is found again by shorter and longer text", () => {
  const l = new Learning();
  l.record("gi", "https://github.com/", "GitHub", NOW);
  for (const typed of ["g", "gi", "git", " GI "]) {
    assert.ok(l.scores(typed, NOW).get("https://github.com/").score > 0, typed);
  }
  assert.equal(l.scores("x", NOW).size, 0);
});

test("only text that begins a learned text is direct", () => {
  const l = new Learning();
  l.record("gi", "u", "", NOW);
  assert.equal(l.scores("g", NOW).get("u").direct, true);
  assert.equal(l.scores("gif maker", NOW).get("u").direct, false);
});

test("more picks score higher, exact text scores highest", () => {
  const l = new Learning();
  l.record("m", "once", "", NOW);
  for (let i = 0; i < 4; i++) l.record("m", "often", "", NOW);
  const s = l.scores("m", NOW);
  assert.ok(s.get("often").score > s.get("once").score);
  assert.ok(similarity("ma", "ma") > similarity("m", "ma"));
  assert.ok(similarity("m", "ma") > similarity("m", "mail"));
});

test("old picks fade", () => {
  const l = new Learning();
  for (let i = 0; i < 3; i++) l.record("a", "old", "", NOW - 180 * DAY);
  l.record("a", "new", "", NOW);
  const s = l.scores("a", NOW);
  assert.ok(s.get("new").score > s.get("old").score);
});

test("save, load, merge and forget", () => {
  const l = new Learning();
  l.record("a", "u", "Title", NOW);
  const copy = new Learning(JSON.parse(JSON.stringify(l)));
  assert.deepEqual(copy.toJSON(), l.toJSON());
  copy.merge(l.toJSON(), NOW);
  assert.equal(copy.items.get("u").texts.get("a").weight, 2);
  copy.forget("u");
  assert.equal(copy.pairCount, 0);
});

test("malformed data is ignored", () => {
  const l = new Learning({ items: { a: null, b: { texts: { x: "no", y: [NaN, 1] } } } });
  assert.equal(l.pairCount, 0);
  new Learning(null);
});

test("the store stays bounded and drops the weakest", () => {
  const l = new Learning();
  for (let i = 0; i < MAX_PAIRS; i++) l.record("t" + i, "u" + i, "", NOW - DAY);
  for (let i = 0; i < 5; i++) l.record("keep", "kept", "", NOW);
  assert.ok(l.pairCount <= MAX_PAIRS);
  assert.ok(l.items.has("kept"));
});
