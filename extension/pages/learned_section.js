// The "What it has learned" section of the options page.

import { Learning } from "../background_scripts/searcher/learning.js";

const KEY = "learned";
const read = async () => new Learning((await chrome.storage.local.get(KEY))[KEY]);

async function write(store) {
  await chrome.storage.local.set({ [KEY]: store.toJSON() });
  await chrome.runtime.sendMessage({ handler: "learnedChanged" }).catch(() => {});
  await showSummary();
}

async function showSummary() {
  const store = await read();
  document.querySelector("#learned-summary").textContent =
    `${store.items.size} pages and commands, from ${store.pairCount} typed texts.`;
}

async function importFile(event) {
  const input = event.target;
  const file = input.files[0];
  if (!file) return;
  try {
    const store = await read();
    store.merge(JSON.parse(await file.text()), Date.now());
    await write(store);
  } catch (error) {
    alert("That file couldn't be read: " + error.message);
  }
  input.value = "";
}

async function exportFile() {
  const blob = new Blob([JSON.stringify(await read(), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "searcher-learned.json";
  a.click();
}

export async function init() {
  document.querySelector("#learned-export").addEventListener("click", exportFile);
  document.querySelector("#learned-import").addEventListener("change", importFile);
  document.querySelector("#learned-clear").addEventListener("click", async () => {
    if (confirm("Forget every learned pick?")) await write(new Learning());
  });
  await showSummary();
}
