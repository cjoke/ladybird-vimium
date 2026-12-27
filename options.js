"use strict";

const ext = globalThis.browser ?? globalThis.chrome;

const KNOWN_COMMANDS = [
  "scrollDown",
  "scrollUp",
  "scrollLeft",
  "scrollRight",
  "scrollHalfPageDown",
  "scrollHalfPageUp",
  "scrollToTop",
  "scrollToBottom",
  "activateHints",
  "activateHintsNewTab",
  "yankLink",
  "enterFindMode",
  "findNext",
  "findPrevious",
  "openVomnibar",
  "openVomnibarNewTab",
  "editUrl",
  "editUrlNewTab",
  "openBookmarks",
  "openBookmarksNewTab",
  "saveBookmark",
  "switchTabs",
  "setMark",
  "jumpMark",
  "goBack",
  "goForward",
  "reload",
  "hardReload",
  "copyCurrentUrl",
  "openClipboard",
  "openClipboardNewTab",
  "goUp",
  "goToRoot",
  "focusInput",
  "previousTab",
  "nextTab",
  "goToTabOrNext",
  "firstTab",
  "lastTab",
  "visitPreviousTab",
  "newTab",
  "closeTab",
  "restoreTab",
  "duplicateTab",
  "moveTabLeft",
  "moveTabRight",
  "togglePin",
  "toggleMute",
  "enterInsertMode",
  "toggleHelp",
  "openOptions",
];

const DEFAULT_KEYS = new Set([
  "j", "k", "h", "l", "d", "u", "gg", "G",
  "f", "F", "yf", "/", "n", "N",
  "o", "O", "ge", "gE", "b", "B", "gb", "T",
  "m", "`", "H", "L", "r", "R", "yy", "p", "P",
  "gu", "gU", "gi", "J", "gT", "K", "gt", "g0", "g$",
  "^", "t", "x", "X", "yt", "<<", ">>",
  "i", "?", "g?", "g,", "<a-p>", "<a-m>",
]);

const KNOWN_COMMAND_SET = new Set(KNOWN_COMMANDS);

const scrollStepEl = document.getElementById("scrollStep");
const smoothScrollEl = document.getElementById("smoothScroll");
const hintCharsEl = document.getElementById("hintChars");
const searchUrlEl = document.getElementById("searchUrl");
const customKeyMappingsEl = document.getElementById("customKeyMappings");
const mappingWarningsEl = document.getElementById("mappingWarnings");
const commandRefListEl = document.getElementById("commandRefList");
const rulesContainerEl = document.getElementById("rulesContainer");
const bookmarksListEl = document.getElementById("bookmarksList");
const marksListEl = document.getElementById("marksList");
const statusBarEl = document.getElementById("statusBar");
const saveBtn = document.getElementById("saveBtn");
const resetBtn = document.getElementById("resetBtn");
const addRuleBtn = document.getElementById("addRuleBtn");
const exportBtn = document.getElementById("exportBtn");
const importBtn = document.getElementById("importBtn");
const importFileEl = document.getElementById("importFile");

let statusTimer = null;

function showStatus(text, isError = false) {
  if (statusTimer) {
    clearTimeout(statusTimer);
  }
  statusBarEl.textContent = text;
  statusBarEl.className = isError ? "status-bar error" : "status-bar";
  statusTimer = setTimeout(() => {
    statusBarEl.textContent = "";
    statusBarEl.className = "status-bar";
  }, 3000);
}

async function sendBg(message) {
  return ext.runtime.sendMessage(message);
}

function renderCommandReference() {
  commandRefListEl.replaceChildren();
  for (const name of KNOWN_COMMANDS) {
    const code = document.createElement("code");
    code.textContent = name;
    commandRefListEl.append(code);
  }
}

function validateMappings(text) {
  const warnings = [];
  const lines = String(text || "").split(/\r?\n/);
  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith('"')) {
      return;
    }
    const parts = line.split(/\s+/);
    const verb = parts[0];
    if (verb === "unmapAll") {
      return;
    }
    if (verb === "unmap") {
      if (parts.length < 2) {
        warnings.push(`Line ${idx + 1}: unmap expects a key sequence.`);
      }
      return;
    }
    if (verb === "map") {
      if (parts.length < 3) {
        warnings.push(`Line ${idx + 1}: map expects <key> <commandOrDefaultKey>.`);
        return;
      }
      const target = parts[2];
      if (!KNOWN_COMMAND_SET.has(target) && !DEFAULT_KEYS.has(target)) {
        warnings.push(`Line ${idx + 1}: unknown target "${target}".`);
      }
      return;
    }
    warnings.push(`Line ${idx + 1}: unknown directive "${verb}" (use map, unmap, or unmapAll).`);
  });

  mappingWarningsEl.textContent = warnings.join(" ");
}

function addRuleRow(rule = { pattern: "", passKeys: "" }) {
  const row = document.createElement("div");
  row.className = "rule-row";

  const patternInput = document.createElement("input");
  patternInput.type = "text";
  patternInput.className = "rule-pattern";
  patternInput.placeholder = "*://mail.google.com/*";
  patternInput.value = rule.pattern || "";
  patternInput.spellcheck = false;

  const passInput = document.createElement("input");
  passInput.type = "text";
  passInput.className = "rule-passkeys";
  passInput.placeholder = "Pass keys (blank = all)";
  passInput.value = rule.passKeys || "";
  passInput.spellcheck = false;

  const removeBtn = document.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = "btn danger";
  removeBtn.textContent = "Remove";
  removeBtn.addEventListener("click", () => {
    row.remove();
    if (rulesContainerEl.children.length === 0) {
      renderEmptyRulesNote();
    }
  });

  const emptyNote = rulesContainerEl.querySelector(".empty-note");
  if (emptyNote) {
    emptyNote.remove();
  }

  row.append(patternInput, passInput, removeBtn);
  rulesContainerEl.append(row);
}

function renderEmptyRulesNote() {
  rulesContainerEl.replaceChildren();
  const note = document.createElement("div");
  note.className = "empty-note";
  note.textContent = "No exclusion rules configured. Click \"Add Rule\" to disable or restrict keys on specific sites.";
  rulesContainerEl.append(note);
}

function renderRules(rules) {
  rulesContainerEl.replaceChildren();
  if (!Array.isArray(rules) || rules.length === 0) {
    renderEmptyRulesNote();
    return;
  }
  for (const rule of rules) {
    addRuleRow(rule);
  }
}

function collectRulesFromForm() {
  const rows = Array.from(rulesContainerEl.querySelectorAll(".rule-row"));
  const rules = [];
  for (const row of rows) {
    const pattern = row.querySelector(".rule-pattern")?.value?.trim() || "";
    const passKeys = row.querySelector(".rule-passkeys")?.value?.trim() || "";
    if (pattern) {
      rules.push({ pattern, passKeys });
    }
  }
  return rules;
}

function populateSettings(settings) {
  scrollStepEl.value = String(settings.scrollStep ?? 60);
  smoothScrollEl.checked = Boolean(settings.smoothScroll);
  hintCharsEl.value = settings.hintChars || "sadfjklewcmpgh";
  searchUrlEl.value = settings.searchUrl || "https://duckduckgo.com/?q=";
  customKeyMappingsEl.value = settings.customKeyMappings || "";
  validateMappings(customKeyMappingsEl.value);
  renderRules(settings.exclusionRules || []);
}

function collectSettingsFromForm() {
  const step = Math.max(10, Math.min(400, parseInt(scrollStepEl.value, 10) || 60));
  const hintChars = Array.from(new Set((hintCharsEl.value || "").toLowerCase().replace(/\s+/g, "").split(""))).join("");
  if (hintChars.length < 2) {
    throw new Error("Hint characters must contain at least 2 unique non-space characters.");
  }
  const searchUrl = searchUrlEl.value.trim() || "https://duckduckgo.com/?q=";
  return {
    scrollStep: step,
    smoothScroll: smoothScrollEl.checked,
    hintChars,
    searchUrl,
    customKeyMappings: customKeyMappingsEl.value,
    exclusionRules: collectRulesFromForm(),
  };
}

function renderSavedData(bookmarks, marks) {
  bookmarksListEl.replaceChildren();
  if (!Array.isArray(bookmarks) || bookmarks.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-note";
    empty.textContent = "No saved bookmarks yet. Press gb on any page to save one.";
    bookmarksListEl.append(empty);
  } else {
    for (const bm of bookmarks) {
      const item = document.createElement("div");
      item.className = "saved-item";

      const meta = document.createElement("div");
      meta.className = "saved-meta";
      const title = document.createElement("div");
      title.className = "saved-title";
      title.textContent = bm.title || bm.url;
      const url = document.createElement("div");
      url.className = "saved-url";
      url.textContent = bm.url;
      meta.append(title, url);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn danger";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        await sendBg({ type: "bookmark-remove", url: bm.url });
        await loadAll();
        showStatus("Bookmark removed.");
      });

      item.append(meta, delBtn);
      bookmarksListEl.append(item);
    }
  }

  marksListEl.replaceChildren();
  const markEntries = marks && typeof marks === "object" ? Object.entries(marks) : [];
  if (markEntries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-note";
    empty.textContent = "No global marks yet. Press m followed by A–Z on any page.";
    marksListEl.append(empty);
  } else {
    markEntries.sort(([a], [b]) => a.localeCompare(b));
    for (const [key, mark] of markEntries) {
      const item = document.createElement("div");
      item.className = "saved-item";

      const meta = document.createElement("div");
      meta.className = "saved-meta";
      const title = document.createElement("div");
      title.className = "saved-title";
      const kbd = document.createElement("code");
      kbd.textContent = `\`${key}`;
      title.append(kbd, document.createTextNode(`  ${mark.title || mark.url}`));
      const url = document.createElement("div");
      url.className = "saved-url";
      url.textContent = mark.url;
      meta.append(title, url);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn danger";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        await sendBg({ type: "mark-remove", key });
        await loadAll();
        showStatus(`Removed global mark '${key}'.`);
      });

      item.append(meta, delBtn);
      marksListEl.append(item);
    }
  }
}

async function loadAll() {
  const res = await sendBg({ type: "get-options-state" });
  if (res?.ok) {
    populateSettings(res.settings);
    renderSavedData(res.customBookmarks, res.globalMarks);
  } else {
    showStatus(res?.message || "Failed to load settings.", true);
  }
}

saveBtn.addEventListener("click", async () => {
  try {
    const settings = collectSettingsFromForm();
    const res = await sendBg({ type: "save-settings", settings });
    if (res?.ok) {
      populateSettings(res.settings);
      showStatus("Settings saved and applied to open tabs.");
    } else {
      showStatus(res?.message || "Failed to save settings.", true);
    }
  } catch (error) {
    showStatus(error.message || String(error), true);
  }
});

resetBtn.addEventListener("click", async () => {
  const res = await sendBg({ type: "reset-settings" });
  if (res?.ok) {
    populateSettings(res.settings);
    showStatus("Settings reset to defaults.");
  } else {
    showStatus(res?.message || "Failed to reset settings.", true);
  }
});

addRuleBtn.addEventListener("click", () => addRuleRow());

customKeyMappingsEl.addEventListener("input", () => {
  validateMappings(customKeyMappingsEl.value);
});

for (const chip of document.querySelectorAll(".chip[data-search]")) {
  chip.addEventListener("click", () => {
    searchUrlEl.value = chip.getAttribute("data-search") || "";
  });
}

exportBtn.addEventListener("click", () => {
  try {
    const settings = collectSettingsFromForm();
    const blob = new Blob([JSON.stringify(settings, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ladybird-vimium-settings.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    showStatus(error.message || String(error), true);
  }
});

importBtn.addEventListener("click", () => {
  importFileEl.value = "";
  importFileEl.click();
});

importFileEl.addEventListener("change", async () => {
  const file = importFileEl.files?.[0];
  if (!file) {
    return;
  }
  try {
    const parsed = JSON.parse(await file.text());
    const res = await sendBg({ type: "save-settings", settings: parsed });
    if (res?.ok) {
      populateSettings(res.settings);
      showStatus("Settings imported and applied.");
    } else {
      showStatus(res?.message || "Failed to import settings.", true);
    }
  } catch (error) {
    showStatus(`Invalid JSON: ${error.message}`, true);
  }
});

renderCommandReference();
loadAll();
