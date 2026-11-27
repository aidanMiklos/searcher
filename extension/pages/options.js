import "./all_content_scripts.js";
import * as exclusionRulesEditor from "./exclusion_rules_editor.js";
import * as commands from "../background_scripts/commands.js";
import * as userSearchEngines from "../background_scripts/user_search_engines.js";
import * as learnedSection from "./learned_section.js";
import * as groups from "../background_scripts/searcher/groups.js";

const options = {
  filterLinkHints: "boolean",
  grabBackFocus: "boolean",
  hideHud: "boolean",
  ignoreKeyboardLayout: "boolean",
  keyMappings: "string",
  linkHintCharacters: "string",
  linkHintNumbers: "string",
  newTabCustomUrl: "string",
  newTabDestination: "option",
  nextPatterns: "string",
  previousPatterns: "string",
  regexFindMode: "boolean",
  scrollStepSize: "number",
  searchEngines: "string",
  searcherGroups: "string",
  settingsVersion: "string", // This is a hidden field.
  smoothScroll: "boolean",
  userDefinedLinkHintCss: "string",
  waitForEnterForFilteredHints: "boolean",
};

export async function init() {
  await Settings.onLoaded();

  const shortcutLabel = document.querySelector("#shortcut-to-save-all");
  shortcutLabel.textContent = KeyboardUtils.platform == "Mac" ? "Cmd-Enter" : "Ctrl-Enter";

  const saveButton = document.querySelector("#save");

  const onUpdated = () => {
    maintainNewTabUrlView();
    saveButton.disabled = false;
    saveButton.textContent = "Save changes";
  };

  for (const el of document.querySelectorAll("input, textarea")) {
    // We want to immediately enable the save button when a setting is changed, so we want to use
    // the HTML element's "input" event here rather than the "change" event.
    el.addEventListener("input", () => onUpdated());
    el.addEventListener("blur", () => {
      showValidationErrors();
    });
  }

  saveButton.addEventListener("click", () => save());

  getEl("filterLinkHints").addEventListener(
    "click",
    () => maintainLinkHintsView(),
  );

  document.querySelector("#download-backup").addEventListener(
    "mousedown",
    () => onDownloadBackupClicked(),
    true,
  );
  document.querySelector("#upload-backup").addEventListener(
    "change",
    () => onUploadBackupClicked(),
  );

  for (const el of document.querySelectorAll(".reset-link a")) {
    el.addEventListener("click", (event) => {
      resetInputValue(event);
      showValidationErrors();
      onUpdated();
    });
  }

  globalThis.onbeforeunload = () => {
    if (!saveButton.disabled) {
      return "You have unsaved changes to options.";
    }
  };

  document.addEventListener("keydown", (event) => {
    // Firefox on Mac doesn't pass ctrl-enter to our page because MacOS Sequoia treats it as a
    // shortcut for right click; typing it shows a context menu. So, we also allow cmd-enter to save
    // all options. Note that ctrl-enter still works on Chrome for some reason.
    const isCtrlEnter = event.ctrlKey && event.keyCode === 13;
    const isCmdEnter = event.metaKey && event.keyCode === 13;
    if (isCtrlEnter || isCmdEnter) {
      save();
    }
  });

  document.querySelector("#add-homebase-sheets").addEventListener("click", async () => {
    await addHomebaseSheets();
    showValidationErrors();
    onUpdated();
  });

  showHomebaseIfRunning();

  exclusionRulesEditor.Editor.init();
  exclusionRulesEditor.Editor.addEventListener("input", onUpdated);

  const settings = Settings.getSettings();
  setFormFromSettings(settings);
}

export function getEl(optionName) {
  return document.querySelector(`*[name="${optionName}"]`);
}

// Invoked when the user clicks the "reset" button next to an option's text field.
function resetInputValue(event) {
  const parentDiv = event.target.parentNode.parentNode;
  console.assert(parentDiv?.tagName == "DIV", "Expected parent to be a div", event.target);
  const input = parentDiv.querySelector("input") || parentDiv.querySelector("textarea");
  const optionName = input.name;
  const defaultValue = Settings.defaultOptions[optionName];
  input.value = defaultValue;
  event.preventDefault();
}

function setFormFromSettings(settings) {
  for (const [optionName, optionType] of Object.entries(options)) {
    const el = getEl(optionName);
    const value = settings[optionName];
    switch (optionType) {
      case "boolean":
        el.checked = value;
        break;
      case "number":
        el.value = value;
        break;
      case "string":
        el.value = value;
        break;
      case "option": {
        const optionEl = document.querySelector(`input[name="${optionName}"][value="${value}"]`);
        optionEl.checked = true;
        break;
      }
      default:
        throw new Error(`Unrecognized option type ${optionType}`);
    }
  }

  exclusionRulesEditor.Editor.setForm(settings["exclusionRules"]);

  document.querySelector("#upload-backup").value = "";
  maintainLinkHintsView();
  maintainNewTabUrlView();
}

function getSettingsFromForm() {
  const settings = {};
  for (const [optionName, optionType] of Object.entries(options)) {
    const el = getEl(optionName);
    let value;
    switch (optionType) {
      case "boolean":
        value = el.checked;
        break;
      case "number":
        value = parseFloat(el.value);
        break;
      case "string":
        value = el.value.trim();
        break;
      case "option": {
        const optionEl = document.querySelector(`input[name="${optionName}"]:checked`);
        value = optionEl.value;
        break;
      }
      default:
        throw new Error(`Unrecognized option type ${optionType}`);
    }
    if (value !== null) {
      settings[optionName] = value;
    }
  }
  if (settings["linkHintCharacters"] != null) {
    settings["linkHintCharacters"] = settings["linkHintCharacters"].toLowerCase();
  }
  settings["exclusionRules"] = exclusionRulesEditor.Editor.getRules();
  return settings;
}

function getValidationErrors() {
  const results = {};
  let text, parsed;

  // keyMappings field.
  text = getEl("keyMappings").value.trim();
  parsed = commands.KeyMappingsParser.parse(text);
  if (parsed.validationErrors.length > 0) {
    results["keyMappings"] = parsed.validationErrors.join("\n");
  }

  // searchEngines field.
  text = getEl("searchEngines").value.trim();
  parsed = userSearchEngines.parseConfig(text);
  if (parsed.validationErrors.length > 0) {
    results["searchEngines"] = parsed.validationErrors.join("\n");
  }

  // searcherGroups field.
  text = getEl("searcherGroups").value.trim();
  parsed = groups.parse(text);
  const engines = userSearchEngines.parseConfig(getEl("searchEngines").value).keywordToEngine;
  for (const word of parsed.groups.keys()) {
    if (Object.hasOwn(engines, word)) {
      parsed.errors.push(`"${word}" is also a search engine's keyword; the search engine wins.`);
    }
  }
  if (parsed.errors.length > 0) {
    results["searcherGroups"] = parsed.errors.join("\n");
  }

  // linkHintCharacters field.
  text = getEl("linkHintCharacters").value.trim();
  if (text != removeDuplicateChars(text)) {
    results["linkHintCharacters"] = "This cannot contain duplicate characters.";
  } else if (text.length <= 1) {
    results["linkHintCharacters"] = "This must be at least two characters long.";
  }

  // linkHintNumbers field.
  text = getEl("linkHintNumbers").value.trim();
  if (text != removeDuplicateChars(text)) {
    results["linkHintNumbers"] = "This cannot contain duplicate characters.";
  } else if (text.length <= 1) {
    results["linkHintNumbers"] = "This must be at least two characters long.";
  }

  return results;
}

function addValidationMessage(el, message) {
  el.classList.add("validation-error");
  const exampleEl = el.nextElementSibling;
  const messageEl = document.createElement("div");
  messageEl.classList.add("validation-message");
  messageEl.textContent = message;
  exampleEl.after(messageEl);
}

// Returns true if there are errors, false otherwise.
function showValidationErrors() {
  // Remove all previous validation errors.
  let els = document.querySelectorAll(".validation-error");
  for (const el of els) {
    el.classList.remove("validation-error");
  }
  els = document.querySelectorAll(".validation-message");
  for (const el of els) {
    el.remove();
  }

  const errors = getValidationErrors();
  for (const [optionName, message] of Object.entries(errors)) {
    const el = getEl(optionName);
    addValidationMessage(el, message);
  }
  // Some options can be hidden in the UI. If they have validation errors, force them to be shown.
  if (errors["linkHintCharacters"]) {
    showElement(document.querySelector("#link-hint-characters-container"), true);
  }
  if (errors["linkHintNumbers"]) {
    showElement(document.querySelector("#link-hint-numbers-container"), true);
  }
  const hasErrors = Object.keys(errors).length > 0;
  return hasErrors;
}

function removeDuplicateChars(str) {
  const seen = new Set();
  let result = "";
  for (const char of str) {
    if (!seen.has(char)) {
      result += char;
      seen.add(char);
    }
  }
  return result;
}

export async function save() {
  const hasErrors = showValidationErrors();
  if (hasErrors) {
    // TODO(philc): If no fields with validation errors are in view, scroll one of them into view
    // so it's clear what the issue is.
    return;
  }

  await Settings.setSettings(getSettingsFromForm());
  const el = document.querySelector("#save");
  el.disabled = true;
  el.textContent = "Saved";
}

function showElement(el, visible) {
  el.style.display = visible ? null : "none";
}

// Hide or show extra form elements depending on which radio button is selected for
// newTabDestination.
function maintainNewTabUrlView() {
  const destination = document.querySelector("[name=newTabDestination]:checked").value;
  showElement(
    document.querySelector("[name=newTabCustomUrl]"),
    destination == Settings.newTabDestinations.customUrl,
  );
}

// Display the UI for link hint numbers vs. characters, depending upon the value of
// "filterLinkHints".
function maintainLinkHintsView() {
  const errors = getValidationErrors();
  const isFilteredLinkhints = getEl("filterLinkHints").checked;
  showElement(
    document.querySelector("#link-hint-characters-container"),
    !isFilteredLinkhints || errors["linkHintCharacters"],
  );
  showElement(
    document.querySelector("#link-hint-numbers-container"),
    isFilteredLinkhints || errors["linkHintNumbers"],
  );
  showElement(
    document.querySelector("#wait-for-enter"),
    isFilteredLinkhints,
  );
}

const HOMEBASE = "http://localhost:7070";

// The homebase button is only shown to people who run homebase.
async function showHomebaseIfRunning() {
  try {
    const response = await fetch(HOMEBASE + "/api/notes", { signal: AbortSignal.timeout(1500) });
    if (response.ok) document.querySelector("#homebase-sheets").hidden = false;
  } catch {
    // Not running here.
  }
}

// Adds homebase's cheat sheets to the group "c", or to a group called "Cheat sheets" if there is
// one. Pages already in the list are left as they are.
async function addHomebaseSheets() {
  const status = document.querySelector("#homebase-sheets-status");
  const field = getEl("searcherGroups");
  let notes;
  try {
    const response = await fetch(HOMEBASE + "/api/notes");
    notes = (await response.json()).notes;
  } catch {
    status.textContent = `Couldn't reach homebase at ${HOMEBASE}.`;
    return;
  }
  const sheets = notes.filter((n) => n.type === "sheet");
  const { groups: parsed } = groups.parse(field.value);
  const existing = [...parsed.values()].find((g) => /cheat ?sheets?/i.test(g.name));
  const word = existing?.word ?? "c";
  const group = parsed.get(word);
  const lines = [];
  if (!group) lines.push(`${word}: Cheat sheets`);
  const urls = new Set(group?.pages.map((p) => p.url));
  const tags = new Set(group?.pages.map((p) => p.tag));
  let added = 0;
  for (const sheet of sheets) {
    const url = `${HOMEBASE}/apps/notes/#${sheet.id}`;
    if (urls.has(url)) continue;
    let tag = sheet.id.replace(/-cheat-sheet$/, "");
    for (let n = 2; tags.has(tag); n++) tag = sheet.id.replace(/-cheat-sheet$/, "") + n;
    tags.add(tag);
    lines.push(`${word} ${tag} ${url} ${sheet.title || tag}`);
    added++;
  }
  if (lines.length > 0) field.value = field.value.replace(/\s*$/, "\n\n") + lines.join("\n");
  status.textContent = added > 0
    ? `Added ${added} of ${sheets.length} cheat sheets to "${word}". Save to use them.`
    : `All ${sheets.length} cheat sheets are already in "${word}".`;
}

export function prepareBackupSettings() {
  const settings = Settings.pruneOutDefaultValues(getSettingsFromForm());
  // Serialize the JSON keys in order, so that they're stable across backups. See #4764.
  const keys = Object.keys(settings).sort();
  const sortedSettings = Object.fromEntries(keys.map((k) => [k, settings[k]]));
  // Don't use an array replacer in JSON.stringify; it filters nested object keys too, which would
  // drop nested fields inside exclusionRules (e.g. `pattern`, `passKeys`). See #4853.
  return JSON.stringify(sortedSettings, null, 2) + "\n";
}

function onDownloadBackupClicked() {
  const settings = prepareBackupSettings();
  const blob = new Blob([settings]);
  document.querySelector("#download-backup").href = URL.createObjectURL(blob);
}

function onUploadBackupClicked() {
  if (document.activeElement) {
    document.activeElement.blur();
  }

  const files = event.target.files;
  if (files.length === 1) {
    const file = files[0];
    const reader = new FileReader();
    reader.readAsText(file);
    reader.onload = async () => {
      let backup;
      try {
        backup = JSON.parse(reader.result);
      } catch (error) {
        console.log("parsing error:", error);
        alert("Failed to parse Searcher backup: " + error);
        return;
      }

      await Settings.setSettings(backup);
      setFormFromSettings(Settings.getSettings());
      const saveButton = document.querySelector("#save");
      saveButton.disabled = true;
      saveButton.textContent = "Saved";
      alert("Settings have been restored from the backup.");
    };
  }
}

const testEnv = globalThis.window == null ||
  globalThis.window.location.search.includes("dom_tests=true");
if (!testEnv) {
  document.addEventListener("DOMContentLoaded", async () => {
    await Settings.onLoaded();
    DomUtils.injectUserCss();
    await commands.Commands.init();
    await init();
    await learnedSection.init();
  });
}
