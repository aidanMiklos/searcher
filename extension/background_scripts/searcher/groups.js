// Groups of pages with words of their own, set in the options:
//
//   c: Cheat sheets
//   c git http://localhost:7070/apps/notes/#git-cheat-sheet Git cheat sheet
//   c pgdocs https://www.postgresql.org/search/?q=%s PostgreSQL docs
//
// In the launcher "c " searches only the group, "c git" opens that page, and "c pgdocs window
// functions" searches with a page whose address has %s. No browser dependencies.

import * as rank from "./rank.js";

const parseLines = (text) =>
  (text ?? "").replace(/\\\n/g, "").split("\n").map((l) => l.trim())
    .filter((l) => l.length > 0 && !'#"'.includes(l[0]));

// Returns { groups: Map(word -> { word, name, pages }), errors }.
export function parse(text) {
  const groups = new Map();
  const errors = [];
  const lines = parseLines(text);
  // Groups first, so that a page may come before its group's line.
  for (const line of lines) {
    const found = line.match(/^(\S+):(?:\s+(.*))?$/);
    if (!found) continue;
    const [, word, name] = found;
    if (groups.has(word)) errors.push(`The group "${word}" is defined twice: ${line}`);
    else groups.set(word, { word, name: name?.trim() || word, pages: [] });
  }
  for (const line of lines) {
    if (/^\S+:(\s|$)/.test(line)) continue;
    const [word, tag, url, ...title] = line.split(/\s+/);
    const group = groups.get(word);
    if (!group) {
      errors.push(`"${word}" isn't a group; add a line "${word}: Its name" for it: ${line}`);
    } else if (!url) {
      errors.push(`A page needs a group, a word and an address: ${line}`);
    } else if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
      errors.push(`This address doesn't start with http:// or similar: ${line}`);
    } else if (group.pages.some((p) => p.tag === tag)) {
      errors.push(`"${word} ${tag}" is defined twice: ${line}`);
    } else {
      group.pages.push({ tag, url, title: title.join(" ") || tag, search: url.includes("%s") });
    }
  }
  return { groups, errors };
}

// The address a page with %s opens for some text.
export const searchUrl = (url, text) =>
  url.replaceAll("%s", encodeURIComponent(text).replace(/%20/g, "+"));

function entry(group, page) {
  const e = rank.prepare({ kind: "page", url: page.url, title: page.title });
  // The word counts as the start of the title, so "git" matches "git" before "GitHub".
  e.f.title = rank.fold(page.tag) + " " + e.f.title;
  e.f.all = e.f.title + "\n" + e.f.url;
  e.page = page;
  e.group = group;
  return e;
}

function row(group, page, extra = {}) {
  return {
    kind: "page",
    title: page.title,
    detail: `${group.word} ${page.tag}  ·  ${rank.displayUrl(page.url)}`,
    url: page.url,
    group: group.name,
    ...extra,
  };
}

// Rows for what was typed after a group's word.
//  - learned: what Learning.scores() returned for `text`.
export function results(group, text, learned, now, limit = 30) {
  const words = text.trim().split(/\s+/).filter((w) => w);
  if (words.length === 0) return group.pages.map((p) => row(group, p)).slice(0, limit);

  const rows = [];
  // A page's own word, exactly: that page first, or a search with the rest.
  const exact = group.pages.find((p) => p.tag === words[0]);
  if (exact?.search) {
    const rest = words.slice(1).join(" ");
    rows.push(row(group, exact, {
      title: rest ? rest : exact.title,
      detail: `${exact.title}  ·  ${group.word} ${exact.tag}`,
      url: searchUrl(exact.url, rest),
      learned: false,
      search: true,
    }));
    if (rest) return rows;
  } else if (exact && words.length === 1) {
    rows.push(row(group, exact));
  }

  const shown = rows.length > 0 ? exact : null;
  const entries = group.pages.filter((p) => p !== shown).map((p) => entry(group, p));
  const ranked = rank.rank(entries, words.join(" "), learned, now, limit);
  for (const r of ranked) rows.push(row(group, r.entry.page, { learned: r.learned > 0 }));
  return rows.slice(0, limit);
}
