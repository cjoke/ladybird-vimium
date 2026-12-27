"use strict";

(() => {
  if (window.__ladybirdVimiumInitialized) {
    return;
  }
  window.__ladybirdVimiumInitialized = true;

  const ext = globalThis.browser ?? globalThis.chrome;

  const CONFIG = {
    scrollStep: 60,
    smoothScroll: false,
    sequenceTimeoutMs: 1000,
    hintChars: "sadfjklewcmpgh",
    searchUrl: "https://duckduckgo.com/?q=",
    customKeyMappings: "",
    exclusionRules: [],
  };

  const MODE = {
    NORMAL: "normal",
    INSERT: "insert",
    HINTS: "hints",
    VOMNIBAR: "vomnibar",
    FIND: "find",
    MARK_SET: "mark-set",
    MARK_JUMP: "mark-jump",
  };

  const HINT_ACTION = {
    CURRENT_TAB: "current-tab",
    NEW_TAB: "new-tab",
    YANK: "yank",
  };

  const HELP_ENTRIES = [
    ["j / k / h / l", "Scroll down / up / left / right"],
    ["d / u", "Scroll half-page down / up"],
    ["gg / G", "Scroll to top / bottom"],
    ["f / F", "Link hints (current tab / new background tab)"],
    ["yf", "Copy link URL via hints"],
    ["/", "Find in page (n / N for next / previous match)"],
    ["o / O", "Open URL, bookmark, or history (current / new tab)"],
    ["ge / gE", "Edit active URL (current / new tab)"],
    ["b / B", "Search & open bookmarks (current / new tab; Ctrl+d deletes saved)"],
    ["gb", "Bookmark active page (title editable)"],
    ["T", "Search & switch open tabs"],
    ["m<a-z> / `<a-z>", "Set / jump to local page scroll mark"],
    ["m<A-Z> / `<A-Z>", "Set / jump to global URL mark"],
    ["H / L", "History back / forward"],
    ["r / R", "Reload / hard reload"],
    ["yy", "Copy current URL"],
    ["p / P", "Open clipboard URL (current / new tab)"],
    ["gu / gU", "Go up one path level / go to site root"],
    ["gi", "Focus first text input"],
    ["J / gT", "Previous tab"],
    ["K / gt", "Next tab (or Ngt for Nth tab)"],
    ["g0 / g$", "First / last tab"],
    ["^", "Switch to previously active tab"],
    ["t / yt", "New tab / duplicate tab"],
    ["x / X", "Close tab (skips pinned) / restore closed tab"],
    ["<< / >>", "Move tab left / right"],
    ["Alt+p / Alt+m", "Pin / mute current tab"],
    ["g,", "Open ladybird-vimium Options page"],
    ["i / Esc", "Enter Insert mode / exit mode or blur input"],
    ["? / g?", "Toggle this help"],
  ];

  const state = {
    mode: MODE.NORMAL,
    manualInsert: false,
    keyBuffer: "",
    countBuffer: "",
    sequenceTimer: null,
    helpVisible: false,
    hintAction: null,
    hintInput: "",
    hints: [],
    localMarks: new Map(),
    // Vomnibar state
    vomnibarMode: null,
    vomnibarNewTab: false,
    vomnibarItems: [],
    vomnibarSelected: -1,
    vomnibarQueryId: 0,
    vomnibarDebounce: null,
    // Find state
    findQuery: "",
    findMatches: [],
    findIndex: -1,
    // Exclusion state (re-evaluated whenever SPA changes URL)
    lastUrl: window.location.href,
    siteDisabled: false,
    passKeys: new Set(),
  };

  // --- Background messaging helpers ---

  async function sendBackground(message) {
    if (!ext?.runtime?.sendMessage) {
      return { ok: false, message: "Extension runtime unavailable" };
    }
    try {
      const res = await ext.runtime.sendMessage(message);
      return res || { ok: false };
    } catch (error) {
      return { ok: false, message: error?.message || String(error) };
    }
  }

  async function runBackgroundCommand(message) {
    const res = await sendBackground(message);
    if (res?.message) {
      renderHud(res.message, 1600);
    }
    return res;
  }

  // --- Exclusion rules & SPA URL tracking ---

  function compileExclusionPattern(pattern) {
    const trimmed = String(pattern || "").trim();
    if (!trimmed) {
      return null;
    }
    if (trimmed.length >= 2 && trimmed.startsWith("/") && trimmed.endsWith("/")) {
      try {
        return new RegExp(trimmed.slice(1, -1), "i");
      } catch {
        return null;
      }
    }
    const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    try {
      return new RegExp(`^${escaped}$`, "i");
    } catch {
      return null;
    }
  }

  let compiledExclusionRules = [];

  function rebuildExclusionRules() {
    compiledExclusionRules = [];
    for (const rule of CONFIG.exclusionRules || []) {
      const regex = compileExclusionPattern(rule.pattern);
      if (regex) {
        compiledExclusionRules.push({
          regex,
          passKeys: String(rule.passKeys || ""),
        });
      }
    }
    evaluateExclusionsForUrl(window.location.href);
  }

  function evaluateExclusionsForUrl(url) {
    state.lastUrl = url;
    state.siteDisabled = false;
    state.passKeys = new Set();

    for (const rule of compiledExclusionRules) {
      if (!rule.regex.test(url)) {
        continue;
      }
      if (!rule.passKeys) {
        state.siteDisabled = true;
        return;
      }
      for (const ch of rule.passKeys) {
        state.passKeys.add(ch);
      }
    }
  }

  function syncUrlState() {
    const currentUrl = window.location.href;
    if (currentUrl !== state.lastUrl) {
      if (state.mode === MODE.HINTS) {
        clearHints();
      }
      evaluateExclusionsForUrl(currentUrl);
    }
  }

  window.addEventListener("popstate", syncUrlState);
  window.addEventListener("hashchange", syncUrlState);

  // --- Editable element detection (open Shadow DOM + composedPath) ---

  const NON_TEXT_INPUT_TYPES = new Set([
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "submit",
  ]);

  function getDeepActiveElement(root = document) {
    let active = root.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active;
  }

  function isEditableElement(el) {
    if (!el || el === document.body || el === document.documentElement) {
      return false;
    }
    if (el.isContentEditable) {
      return true;
    }
    const tag = el.tagName?.toLowerCase();
    if (tag === "textarea" || tag === "select") {
      return !el.disabled && !el.readOnly;
    }
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      return !NON_TEXT_INPUT_TYPES.has(type) && !el.disabled && !el.readOnly;
    }
    const role = el.getAttribute?.("role");
    if (role === "textbox" || role === "searchbox" || role === "combobox") {
      return true;
    }
    return false;
  }

  function isInsertActive(event = null) {
    if (state.manualInsert) {
      return true;
    }
    if (isEditableElement(getDeepActiveElement())) {
      return true;
    }
    if (event && typeof event.composedPath === "function") {
      const target = event.composedPath()[0];
      if (target && target !== window && target !== document && isEditableElement(target)) {
        return true;
      }
    }
    return false;
  }

  // --- Shadow DOM UI Host (HUD, Help, Hints, Vomnibar, Find Bar) ---

  let uiHost = null;
  let uiShadow = null;
  let hudBadge = null;
  let helpOverlay = null;
  let hintsLayer = null;
  let vomnibarBackdrop = null;
  let vomnibarHeaderLabel = null;
  let vomnibarHeaderHint = null;
  let vomnibarInput = null;
  let vomnibarList = null;
  let findBar = null;
  let findInput = null;
  let findCount = null;
  let toastTimer = null;

  function buildHelpDialog() {
    const backdrop = document.createElement("div");
    backdrop.className = "lv-help-backdrop";
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) {
        setHelpVisible(false);
      }
    });

    const dialog = document.createElement("div");
    dialog.className = "lv-help-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-label", "ladybird-vimium shortcuts");

    const heading = document.createElement("h2");
    heading.append(document.createTextNode("ladybird-vimium"));

    const rightControls = document.createElement("div");
    rightControls.className = "lv-help-actions";

    const optionsBtn = document.createElement("button");
    optionsBtn.type = "button";
    optionsBtn.className = "lv-help-btn";
    optionsBtn.textContent = "Options (g,)";
    optionsBtn.addEventListener("click", () => {
      setHelpVisible(false);
      runBackgroundCommand({ type: "open-options" });
    });

    const subtitle = document.createElement("span");
    subtitle.textContent = "Press ? or Esc to close";

    rightControls.append(optionsBtn, subtitle);
    heading.append(rightControls);

    const grid = document.createElement("div");
    grid.className = "lv-help-grid";
    for (const [keys, desc] of HELP_ENTRIES) {
      const kbd = document.createElement("kbd");
      kbd.textContent = keys;
      const label = document.createElement("div");
      label.textContent = desc;
      grid.append(kbd, label);
    }

    dialog.append(heading, grid);
    backdrop.append(dialog);
    return backdrop;
  }

  function buildVomnibar() {
    const backdrop = document.createElement("div");
    backdrop.className = "lv-vomnibar-backdrop";
    backdrop.addEventListener("mousedown", (event) => {
      if (event.target === backdrop) {
        closeVomnibar();
      }
    });

    const box = document.createElement("div");
    box.className = "lv-vomnibar";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", "Vomnibar");

    const header = document.createElement("div");
    header.className = "lv-vomnibar-header";
    vomnibarHeaderLabel = document.createElement("span");
    vomnibarHeaderLabel.className = "lv-vomnibar-mode";
    vomnibarHeaderHint = document.createElement("span");
    vomnibarHeaderHint.className = "lv-vomnibar-hint";
    header.append(vomnibarHeaderLabel, vomnibarHeaderHint);

    vomnibarInput = document.createElement("input");
    vomnibarInput.type = "text";
    vomnibarInput.className = "lv-vomnibar-input";
    vomnibarInput.autocomplete = "off";
    vomnibarInput.spellcheck = false;
    vomnibarInput.addEventListener("input", onVomnibarInput);
    vomnibarInput.addEventListener("keydown", onVomnibarKeyDown);

    vomnibarList = document.createElement("div");
    vomnibarList.className = "lv-vomnibar-list";

    box.append(header, vomnibarInput, vomnibarList);
    backdrop.append(box);
    return backdrop;
  }

  function buildFindBar() {
    const bar = document.createElement("div");
    bar.className = "lv-findbar";

    const slash = document.createElement("span");
    slash.className = "lv-findbar-prefix";
    slash.textContent = "/";

    findInput = document.createElement("input");
    findInput.type = "text";
    findInput.className = "lv-findbar-input";
    findInput.placeholder = "Find in page…";
    findInput.autocomplete = "off";
    findInput.spellcheck = false;
    findInput.addEventListener("input", () => {
      runFind(findInput.value, { selectFirst: true });
    });
    findInput.addEventListener("keydown", onFindInputKeyDown);

    findCount = document.createElement("span");
    findCount.className = "lv-findbar-count";

    bar.append(slash, findInput, findCount);
    return bar;
  }

  function ensureUi(allowSubframe = false) {
    if (!allowSubframe && window !== window.top) {
      return null;
    }
    if (uiHost && uiHost.isConnected) {
      return uiShadow;
    }
    const parent = document.documentElement || document.body;
    if (!parent) {
      return null;
    }

    uiHost = document.createElement("div");
    uiHost.id = "ladybird-vimium-ui-host";
    uiHost.style.cssText =
      "all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;";
    uiShadow = uiHost.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      .lv-hud {
        position: fixed;
        right: 12px;
        bottom: 12px;
        z-index: 2147483647;
        padding: 4px 10px;
        border-radius: 6px;
        background: rgba(24, 24, 27, 0.94);
        color: #f4f4f5;
        border: 1px solid rgba(255, 255, 255, 0.16);
        font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
        pointer-events: none;
        max-width: 60vw;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        display: none;
      }
      .lv-hud.visible { display: block; }
      .lv-hud.insert { border-color: #60a5fa; color: #bfdbfe; }
      .lv-hud.hints { border-color: #eab308; color: #fef08a; }

      .lv-hints-layer {
        position: fixed;
        inset: 0;
        z-index: 2147483645;
        pointer-events: none;
      }
      .lv-hint {
        position: fixed;
        box-sizing: border-box;
        padding: 1px 4px;
        border-radius: 3px;
        border: 1px solid #c38a22;
        background: linear-gradient(to bottom, #fff785 0%, #ffc542 100%);
        color: #302505;
        font: 700 11px/1.15 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        letter-spacing: 0.4px;
        text-transform: uppercase;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.38);
        pointer-events: none;
        white-space: nowrap;
      }
      .lv-hint.hidden { display: none; }
      .lv-hint-matched { color: #a16207; opacity: 0.65; }

      .lv-help-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2147483646;
        background: rgba(0, 0, 0, 0.58);
        display: none;
        align-items: center;
        justify-content: center;
        pointer-events: auto;
      }
      .lv-help-backdrop.visible { display: flex; }
      .lv-help-dialog {
        background: #18181b;
        color: #f4f4f5;
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 10px;
        padding: 18px 22px;
        width: min(640px, 92vw);
        max-height: 84vh;
        overflow: auto;
        font: 13px/1.45 system-ui, -apple-system, sans-serif;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
        pointer-events: auto;
      }
      .lv-help-dialog h2 {
        margin: 0 0 12px;
        font-size: 15px;
        font-weight: 600;
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
      }
      .lv-help-actions {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .lv-help-btn {
        padding: 3px 9px;
        border-radius: 5px;
        border: 1px solid rgba(255, 255, 255, 0.18);
        background: #27272f;
        color: #fde68a;
        font: 600 11px/1.4 system-ui, -apple-system, sans-serif;
        cursor: pointer;
      }
      .lv-help-btn:hover { border-color: #eab308; }
      .lv-help-dialog h2 span {
        font-size: 11px;
        color: #a1a1aa;
        font-weight: 400;
      }
      .lv-help-grid {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 5px 16px;
        align-items: baseline;
      }
      .lv-help-grid kbd {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 4px;
        background: #27272a;
        border: 1px solid #3f3f46;
        color: #fde68a;
        font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      }
      .lv-help-grid div { color: #d4d4d8; }

      .lv-vomnibar-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2147483646;
        background: rgba(0, 0, 0, 0.42);
        display: none;
        align-items: flex-start;
        justify-content: center;
        padding-top: 11vh;
        box-sizing: border-box;
        pointer-events: auto;
      }
      .lv-vomnibar-backdrop.visible { display: flex; }
      .lv-vomnibar {
        width: min(720px, 92vw);
        background: #18181b;
        color: #f4f4f5;
        border: 1px solid rgba(255, 255, 255, 0.18);
        border-radius: 10px;
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.55);
        overflow: hidden;
        font: 13px/1.4 system-ui, -apple-system, sans-serif;
        pointer-events: auto;
      }
      .lv-vomnibar-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 7px 14px 4px;
        background: #202024;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        font-size: 11px;
      }
      .lv-vomnibar-mode {
        color: #fde68a;
        font-weight: 600;
        letter-spacing: 0.3px;
        text-transform: uppercase;
      }
      .lv-vomnibar-hint { color: #a1a1aa; }
      .lv-vomnibar-input {
        width: 100%;
        box-sizing: border-box;
        padding: 11px 14px;
        border: 0;
        outline: none;
        background: #18181b;
        color: #fafafa;
        font: 15px/1.4 system-ui, -apple-system, sans-serif;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
      }
      .lv-vomnibar-list { max-height: 52vh; overflow-y: auto; }
      .lv-vomnibar-item {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 14px;
        cursor: pointer;
        border-bottom: 1px solid rgba(255, 255, 255, 0.05);
      }
      .lv-vomnibar-item:last-child { border-bottom: 0; }
      .lv-vomnibar-item.selected { background: #27272f; }
      .lv-vomnibar-tag {
        flex: 0 0 auto;
        padding: 1px 6px;
        border-radius: 4px;
        font: 600 10px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        text-transform: uppercase;
        background: #27272a;
        color: #a1a1aa;
        border: 1px solid #3f3f46;
      }
      .lv-vomnibar-tag.bookmark { color: #fde68a; border-color: #854d0e; background: rgba(133, 77, 14, 0.25); }
      .lv-vomnibar-tag.saved { color: #86efac; border-color: #166534; background: rgba(22, 101, 52, 0.25); }
      .lv-vomnibar-tag.tab { color: #93c5fd; border-color: #1e40af; background: rgba(30, 64, 175, 0.25); }
      .lv-vomnibar-tag.history { color: #d8b4fe; border-color: #6b21a8; background: rgba(107, 33, 168, 0.22); }
      .lv-vomnibar-text { min-width: 0; flex: 1 1 auto; }
      .lv-vomnibar-title {
        color: #f4f4f5;
        font-size: 13px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .lv-vomnibar-url {
        color: #9ca3af;
        font-size: 11px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .lv-vomnibar-empty { padding: 12px 14px; color: #a1a1aa; font-size: 12px; }

      .lv-findbar {
        position: fixed;
        left: 12px;
        bottom: 12px;
        z-index: 2147483647;
        display: none;
        align-items: center;
        gap: 6px;
        padding: 5px 10px;
        border-radius: 7px;
        background: rgba(24, 24, 27, 0.96);
        border: 1px solid rgba(255, 255, 255, 0.2);
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
        font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        color: #f4f4f5;
        pointer-events: auto;
      }
      .lv-findbar.visible { display: flex; }
      .lv-findbar-prefix { color: #fde68a; font-weight: 700; }
      .lv-findbar-input {
        width: 240px;
        border: 0;
        outline: none;
        background: transparent;
        color: #fafafa;
        font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      }
      .lv-findbar-count {
        color: #a1a1aa;
        font-size: 11px;
        min-width: 44px;
        text-align: right;
      }
    `;

    hintsLayer = document.createElement("div");
    hintsLayer.className = "lv-hints-layer";

    hudBadge = document.createElement("div");
    hudBadge.className = "lv-hud";

    helpOverlay = buildHelpDialog();
    vomnibarBackdrop = buildVomnibar();
    findBar = buildFindBar();

    uiShadow.append(style, hintsLayer, hudBadge, helpOverlay, vomnibarBackdrop, findBar);
    parent.appendChild(uiHost);
    return uiShadow;
  }

  function renderHud(toastText = null, durationMs = 0) {
    if (!ensureUi()) {
      return;
    }
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }

    if (toastText) {
      hudBadge.textContent = toastText;
      hudBadge.className = "lv-hud visible";
      if (durationMs > 0) {
        toastTimer = setTimeout(() => {
          toastTimer = null;
          renderHud();
        }, durationMs);
      }
      return;
    }

    if (state.mode === MODE.HINTS) {
      const modeLabel =
        state.hintAction === HINT_ACTION.NEW_TAB
          ? "OPEN IN NEW TAB"
          : state.hintAction === HINT_ACTION.YANK
            ? "YANK LINK"
            : "OPEN LINK";
      const suffix = state.hintInput ? `: ${state.hintInput.toUpperCase()}` : "";
      hudBadge.textContent = `-- ${modeLabel}${suffix} --`;
      hudBadge.className = "lv-hud visible hints";
      return;
    }

    if (state.mode === MODE.MARK_SET) {
      hudBadge.textContent = "-- SET MARK (a-z local, A-Z global) --";
      hudBadge.className = "lv-hud visible hints";
      return;
    }

    if (state.mode === MODE.MARK_JUMP) {
      hudBadge.textContent = "-- JUMP TO MARK (a-z / A-Z) --";
      hudBadge.className = "lv-hud visible hints";
      return;
    }

    if (state.manualInsert) {
      hudBadge.textContent = "-- INSERT --";
      hudBadge.className = "lv-hud visible insert";
      return;
    }

    const pending = state.countBuffer + state.keyBuffer;
    if (pending) {
      hudBadge.textContent = pending;
      hudBadge.className = "lv-hud visible";
      return;
    }

    hudBadge.className = "lv-hud";
    hudBadge.textContent = "";
  }

  function setHelpVisible(visible) {
    if (window !== window.top) {
      try {
        window.top.postMessage({ __ladybirdVimium: true, action: "toggle-help" }, "*");
      } catch {
        // Ignore cross-origin restrictions
      }
      return;
    }
    state.helpVisible = visible;
    if (!ensureUi()) {
      return;
    }
    helpOverlay.classList.toggle("visible", visible);
  }

  if (window === window.top) {
    window.addEventListener("message", (event) => {
      if (!event.data || event.data.__ladybirdVimium !== true) {
        return;
      }
      if (event.data.action === "toggle-help") {
        setHelpVisible(!state.helpVisible);
      } else if (event.data.action === "open-vomnibar") {
        openVomnibar(event.data.mode, event.data.newTab, event.data.initialValue);
      }
    });
  }

  // --- Vomnibar (o / O / ge / gE / T / b / B / gb) ---

  function openVomnibar(vomnibarMode, newTab = false, initialValue = "") {
    if (window !== window.top) {
      try {
        window.top.postMessage(
          {
            __ladybirdVimium: true,
            action: "open-vomnibar",
            mode: vomnibarMode,
            newTab,
            initialValue,
          },
          "*"
        );
      } catch {
        // Ignore cross-origin restrictions
      }
      return;
    }

    if (!ensureUi()) {
      return;
    }

    clearHints();
    if (state.helpVisible) {
      setHelpVisible(false);
    }
    if (state.mode === MODE.FIND) {
      closeFindBar(false);
    }

    state.mode = MODE.VOMNIBAR;
    state.vomnibarMode = vomnibarMode;
    state.vomnibarNewTab = Boolean(newTab);
    state.vomnibarItems = [];
    state.vomnibarSelected = -1;

    const labels = {
      omni: newTab ? "Open (New Tab)" : "Open",
      "edit-url": newTab ? "Edit URL (New Tab)" : "Edit Active URL",
      bookmarks: newTab ? "Bookmarks (New Tab)" : "Bookmarks",
      tabs: "Switch Tab",
      "add-bookmark": "Save Bookmark",
    };

    const hints = {
      omni: "Enter: open · Shift+Enter: flip tab · Esc: close",
      "edit-url": "Edit URL & press Enter · Shift+Enter: flip tab · Esc: close",
      bookmarks: "Enter: open · Ctrl+d: delete saved · Esc: close",
      tabs: "Enter: switch tab · Esc: close",
      "add-bookmark": "Edit title & press Enter to save · Esc: cancel",
    };

    const placeholders = {
      omni: "Type a URL, search query, bookmark, or history…",
      "edit-url": "Edit current URL…",
      bookmarks: "Search bookmarks…",
      tabs: "Search open tabs…",
      "add-bookmark": "Bookmark title…",
    };

    vomnibarHeaderLabel.textContent = labels[vomnibarMode] || "Open";
    vomnibarHeaderHint.textContent = hints[vomnibarMode] || "";
    vomnibarInput.placeholder = placeholders[vomnibarMode] || "";
    vomnibarInput.value = initialValue;

    vomnibarBackdrop.classList.add("visible");
    vomnibarInput.focus();
    const len = vomnibarInput.value.length;
    try {
      if (vomnibarMode === "add-bookmark") {
        vomnibarInput.setSelectionRange(0, len);
      } else {
        vomnibarInput.setSelectionRange(len, len);
      }
    } catch {
      // Ignore selection error
    }

    renderHud();

    if (vomnibarMode === "add-bookmark") {
      renderAddBookmarkPreview();
    } else if (vomnibarMode === "edit-url") {
      state.vomnibarItems = [];
      renderVomnibarList();
    } else {
      scheduleVomnibarSearch(true);
    }
  }

  function closeVomnibar() {
    if (state.vomnibarDebounce) {
      clearTimeout(state.vomnibarDebounce);
      state.vomnibarDebounce = null;
    }
    state.vomnibarQueryId += 1;
    state.vomnibarItems = [];
    state.vomnibarSelected = -1;
    state.vomnibarMode = null;
    if (vomnibarBackdrop) {
      vomnibarBackdrop.classList.remove("visible");
    }
    if (vomnibarInput) {
      vomnibarInput.blur();
    }
    if (state.mode === MODE.VOMNIBAR) {
      state.mode = MODE.NORMAL;
    }
    renderHud();
  }

  function renderAddBookmarkPreview() {
    vomnibarList.replaceChildren();
    const row = document.createElement("div");
    row.className = "lv-vomnibar-item selected";

    const tag = document.createElement("span");
    tag.className = "lv-vomnibar-tag saved";
    tag.textContent = "save";

    const text = document.createElement("div");
    text.className = "lv-vomnibar-text";
    const titleEl = document.createElement("div");
    titleEl.className = "lv-vomnibar-title";
    titleEl.textContent = vomnibarInput.value.trim() || document.title || window.location.href;
    const urlEl = document.createElement("div");
    urlEl.className = "lv-vomnibar-url";
    urlEl.textContent = window.location.href;

    text.append(titleEl, urlEl);
    row.append(tag, text);
    row.addEventListener("mousedown", (event) => {
      event.preventDefault();
      commitVomnibar(false);
    });
    vomnibarList.append(row);
  }

  function renderVomnibarList() {
    vomnibarList.replaceChildren();
    const items = state.vomnibarItems;

    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "lv-vomnibar-empty";
      if (state.vomnibarMode === "edit-url") {
        empty.textContent = "Press Enter to navigate to the edited URL.";
      } else if (state.vomnibarMode === "bookmarks") {
        empty.textContent = "No matching bookmarks. Use gb to bookmark the current page.";
      } else if (state.vomnibarMode === "tabs") {
        empty.textContent = "No matching open tabs.";
      } else if (vomnibarInput.value.trim()) {
        const normalized = normalizeNavigationInput(vomnibarInput.value);
        empty.textContent = `Press Enter to open ${normalized}`;
      } else {
        empty.textContent = "Type a URL, search term, or choose from bookmarks & history.";
      }
      vomnibarList.append(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    items.forEach((item, idx) => {
      const row = document.createElement("div");
      row.className = idx === state.vomnibarSelected ? "lv-vomnibar-item selected" : "lv-vomnibar-item";

      const tag = document.createElement("span");
      const tagClass = item.custom ? "saved" : item.kind || "";
      tag.className = `lv-vomnibar-tag ${tagClass}`;
      tag.textContent = item.source || item.kind || "url";

      const text = document.createElement("div");
      text.className = "lv-vomnibar-text";
      const titleEl = document.createElement("div");
      titleEl.className = "lv-vomnibar-title";
      titleEl.textContent = item.title || item.url;
      const urlEl = document.createElement("div");
      urlEl.className = "lv-vomnibar-url";
      urlEl.textContent = item.url || "";

      text.append(titleEl, urlEl);
      row.append(tag, text);

      row.addEventListener("mousedown", (event) => {
        event.preventDefault();
        state.vomnibarSelected = idx;
        commitVomnibar(event.shiftKey || event.ctrlKey);
      });
      fragment.append(row);
    });

    vomnibarList.append(fragment);
    if (state.vomnibarSelected >= 0) {
      const selectedEl = vomnibarList.children[state.vomnibarSelected];
      selectedEl?.scrollIntoView?.({ block: "nearest" });
    }
  }

  function scheduleVomnibarSearch(immediate = false) {
    if (state.vomnibarDebounce) {
      clearTimeout(state.vomnibarDebounce);
      state.vomnibarDebounce = null;
    }

    const run = async () => {
      const queryId = ++state.vomnibarQueryId;
      const query = vomnibarInput.value;
      const mode = state.vomnibarMode === "edit-url" ? "omni" : state.vomnibarMode;
      const res = await sendBackground({ type: "vomnibar-search", mode, query });
      if (queryId !== state.vomnibarQueryId || state.mode !== MODE.VOMNIBAR) {
        return;
      }
      const items = Array.isArray(res?.items) ? res.items : [];
      state.vomnibarItems = items;
      if (state.vomnibarMode === "tabs" || state.vomnibarMode === "bookmarks") {
        state.vomnibarSelected = items.length > 0 ? 0 : -1;
      } else {
        state.vomnibarSelected = !query.trim() && items.length > 0 ? 0 : -1;
      }
      renderVomnibarList();
    };

    if (immediate) {
      run();
    } else {
      state.vomnibarDebounce = setTimeout(run, 60);
    }
  }

  function onVomnibarInput() {
    if (state.vomnibarMode === "add-bookmark") {
      renderAddBookmarkPreview();
      return;
    }
    if (state.vomnibarMode === "edit-url") {
      state.vomnibarItems = [];
      state.vomnibarSelected = -1;
      renderVomnibarList();
      return;
    }
    scheduleVomnibarSearch(false);
  }

  async function commitVomnibar(flipTab) {
    const mode = state.vomnibarMode;
    const raw = vomnibarInput.value;
    const newTab = flipTab ? !state.vomnibarNewTab : state.vomnibarNewTab;
    const selected =
      state.vomnibarSelected >= 0 && state.vomnibarSelected < state.vomnibarItems.length
        ? state.vomnibarItems[state.vomnibarSelected]
        : null;

    if (mode === "add-bookmark") {
      const title = raw.trim() || document.title || window.location.href;
      const url = window.location.href;
      closeVomnibar();
      await runBackgroundCommand({ type: "bookmark-add", title, url });
      return;
    }

    if (mode === "tabs") {
      if (!selected) {
        closeVomnibar();
        return;
      }
      closeVomnibar();
      await runBackgroundCommand({ type: "activate-tab", tabId: selected.tabId, windowId: selected.windowId });
      return;
    }

    if (selected) {
      closeVomnibar();
      if (selected.kind === "tab" && !newTab) {
        await runBackgroundCommand({ type: "activate-tab", tabId: selected.tabId, windowId: selected.windowId });
        return;
      }
      await openUrl(selected.url, newTab);
      return;
    }

    const targetUrl = normalizeNavigationInput(raw);
    closeVomnibar();
    if (targetUrl) {
      await openUrl(targetUrl, newTab);
    }
  }

  async function deleteSelectedBookmark() {
    if (state.vomnibarMode !== "bookmarks") {
      return;
    }
    const selected =
      state.vomnibarSelected >= 0 && state.vomnibarSelected < state.vomnibarItems.length
        ? state.vomnibarItems[state.vomnibarSelected]
        : null;
    if (!selected) {
      return;
    }
    if (!selected.custom) {
      renderHud("Native Ladybird bookmarks must be removed in Ctrl+Shift+O", 2000);
      return;
    }
    const res = await sendBackground({ type: "bookmark-remove", url: selected.url });
    if (res?.message) {
      renderHud(res.message, 1500);
    }
    scheduleVomnibarSearch(true);
  }

  function moveVomnibarSelection(delta) {
    const len = state.vomnibarItems.length;
    if (len === 0) {
      return;
    }
    if (state.vomnibarSelected === -1) {
      state.vomnibarSelected = delta > 0 ? 0 : len - 1;
    } else {
      state.vomnibarSelected = (state.vomnibarSelected + delta + len) % len;
    }
    renderVomnibarList();
  }

  function onVomnibarKeyDown(event) {
    event.stopPropagation();

    if (event.key === "Escape") {
      event.preventDefault();
      closeVomnibar();
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      commitVomnibar(event.shiftKey || event.ctrlKey);
      return;
    }

    if (
      event.key === "ArrowDown" ||
      (event.key === "Tab" && !event.shiftKey) ||
      (event.ctrlKey && (event.key === "n" || event.key === "j"))
    ) {
      event.preventDefault();
      moveVomnibarSelection(1);
      return;
    }

    if (
      event.key === "ArrowUp" ||
      (event.key === "Tab" && event.shiftKey) ||
      (event.ctrlKey && (event.key === "p" || event.key === "k"))
    ) {
      event.preventDefault();
      moveVomnibarSelection(-1);
      return;
    }

    if (event.ctrlKey && event.key.toLowerCase() === "d" && state.vomnibarMode === "bookmarks") {
      event.preventDefault();
      deleteSelectedBookmark();
    }
  }

  // --- In-Page Find (/ , n , N) ---

  const SKIP_FIND_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT"]);

  function collectFindMatches(query) {
    if (!query) {
      return [];
    }
    const needle = query.toLowerCase();
    const matches = [];
    const root = document.body || document.documentElement;
    if (!root) {
      return [];
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || SKIP_FIND_TAGS.has(parent.tagName)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (parent.id === "ladybird-vimium-ui-host" || parent.closest?.("#ladybird-vimium-ui-host")) {
          return NodeFilter.FILTER_REJECT;
        }
        if (!node.nodeValue || !node.nodeValue.trim()) {
          return NodeFilter.FILTER_SKIP;
        }
        const style = getComputedStyle(parent);
        if (style.display === "none" || style.visibility === "hidden") {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let node;
    while ((node = walker.nextNode())) {
      const text = node.nodeValue.toLowerCase();
      let pos = 0;
      while ((pos = text.indexOf(needle, pos)) !== -1) {
        matches.push({ node, start: pos, end: pos + needle.length });
        pos += Math.max(1, needle.length);
        if (matches.length >= 2000) {
          return matches;
        }
      }
    }
    return matches;
  }

  function highlightFindMatch(index, showHudStatus = false) {
    const matches = state.findMatches;
    if (matches.length === 0) {
      state.findIndex = -1;
      if (findCount) {
        findCount.textContent = state.findQuery ? "0/0" : "";
      }
      if (showHudStatus && state.findQuery) {
        renderHud(`Pattern not found: ${state.findQuery}`, 1500);
      }
      return;
    }

    const wrapped = ((index % matches.length) + matches.length) % matches.length;
    state.findIndex = wrapped;
    const match = matches[wrapped];

    try {
      const range = document.createRange();
      range.setStart(match.node, match.start);
      range.setEnd(match.node, match.end);

      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }

      const rect = range.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        const el = match.node.parentElement;
        el?.scrollIntoView?.({ block: "center", inline: "nearest" });
      }
    } catch {
      // Ignore stale text node if page mutated
    }

    const counter = `${wrapped + 1}/${matches.length}`;
    if (findCount) {
      findCount.textContent = counter;
    }
    if (showHudStatus) {
      renderHud(`/${state.findQuery} (${counter})`, 1400);
    }
  }

  function runFind(query, { selectFirst = true } = {}) {
    state.findQuery = query;
    state.findMatches = collectFindMatches(query);
    if (state.findMatches.length === 0) {
      window.getSelection()?.removeAllRanges?.();
      highlightFindMatch(-1, false);
      return;
    }
    if (selectFirst) {
      let startIdx = 0;
      for (let i = 0; i < state.findMatches.length; i += 1) {
        const el = state.findMatches[i].node.parentElement;
        if (el && el.getBoundingClientRect().top >= 0) {
          startIdx = i;
          break;
        }
      }
      highlightFindMatch(startIdx, false);
    }
  }

  function stepFind(direction, count = 1) {
    if (!state.findQuery) {
      renderHud("No active search (press /)", 1400);
      return;
    }
    const prevIdx = state.findIndex;
    state.findMatches = collectFindMatches(state.findQuery);
    if (state.findMatches.length === 0) {
      highlightFindMatch(-1, true);
      return;
    }
    const base = prevIdx >= 0 ? prevIdx : direction > 0 ? -1 : 0;
    highlightFindMatch(base + direction * count, true);
  }

  function openFindBar() {
    if (!ensureUi(true)) {
      return;
    }
    clearHints();
    if (state.mode === MODE.VOMNIBAR) {
      closeVomnibar();
    }
    state.mode = MODE.FIND;
    findInput.value = state.findQuery;
    findCount.textContent =
      state.findQuery && state.findMatches.length > 0
        ? `${state.findIndex + 1}/${state.findMatches.length}`
        : "";
    findBar.classList.add("visible");
    findInput.focus();
    findInput.select();
    renderHud();
  }

  function closeFindBar(clearSelection) {
    if (findBar) {
      findBar.classList.remove("visible");
    }
    if (findInput) {
      findInput.blur();
    }
    if (clearSelection) {
      state.findQuery = "";
      state.findMatches = [];
      state.findIndex = -1;
      window.getSelection()?.removeAllRanges?.();
    }
    if (state.mode === MODE.FIND) {
      state.mode = MODE.NORMAL;
    }
    renderHud();
  }

  function onFindInputKeyDown(event) {
    event.stopPropagation();

    if (event.key === "Escape") {
      event.preventDefault();
      closeFindBar(true);
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      const query = findInput.value;
      closeFindBar(false);
      if (query) {
        if (state.findMatches.length === 0) {
          runFind(query, { selectFirst: true });
        }
        if (state.findMatches.length > 0) {
          renderHud(`/${query} (${state.findIndex + 1}/${state.findMatches.length})`, 1400);
        } else {
          renderHud(`Pattern not found: ${query}`, 1500);
        }
      }
    }
  }

  // --- Local & Global Marks (m<key> / `<key>) ---

  async function handleMarkKeyDown(event) {
    if (event.key === "Escape") {
      state.mode = MODE.NORMAL;
      renderHud();
      consumeEvent(event);
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.key.length !== 1) {
      return;
    }

    const markKey = event.key;
    const isSetting = state.mode === MODE.MARK_SET;
    state.mode = MODE.NORMAL;
    consumeEvent(event);

    if (!/^[a-zA-Z]$/.test(markKey)) {
      renderHud("Mark must be a-z (local) or A-Z (global)", 1500);
      return;
    }

    const isGlobal = markKey === markKey.toUpperCase();
    if (isSetting) {
      if (isGlobal) {
        await runBackgroundCommand({
          type: "mark-set",
          key: markKey,
          url: window.location.href,
          title: document.title || window.location.href,
          scrollX: window.scrollX,
          scrollY: window.scrollY,
        });
      } else {
        state.localMarks.set(markKey, { x: window.scrollX, y: window.scrollY });
        renderHud(`Set local mark '${markKey}'`, 1400);
      }
      return;
    }

    if (isGlobal) {
      const res = await sendBackground({ type: "mark-get", key: markKey });
      if (!res?.ok || !res.mark?.url) {
        renderHud(res?.message || `Global mark '${markKey}' not set`, 1500);
        return;
      }
      if (res.mark.url === window.location.href) {
        window.scrollTo({ left: res.mark.scrollX || 0, top: res.mark.scrollY || 0, behavior: "instant" });
      } else {
        await openUrl(res.mark.url, false);
      }
      return;
    }

    const local = state.localMarks.get(markKey);
    if (!local) {
      renderHud(`Local mark '${markKey}' not set`, 1400);
      return;
    }
    window.scrollTo({ left: local.x, top: local.y, behavior: CONFIG.smoothScroll ? "smooth" : "instant" });
    renderHud(`Jumped to mark '${markKey}'`, 1200);
  }

  // --- Link Hints (f / F / yf) ---

  const CLICKABLE_SELECTOR = [
    "a[href]",
    "area[href]",
    "button:not([disabled])",
    'input:not([type="hidden"]):not([disabled])',
    "textarea:not([disabled])",
    "select:not([disabled])",
    "summary",
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="option"]',
    "[onclick]",
    '[tabindex]:not([tabindex="-1"])',
    "label[for]",
  ].join(",");

  const LINK_ONLY_SELECTOR = "a[href], area[href]";

  function isElementVisible(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return false;
    }
    const style = getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  }

  function getFirstVisibleViewportRect(el) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rects = el.getClientRects();
    for (const r of rects) {
      if (r.width >= 2 && r.height >= 2 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw) {
        return r;
      }
    }
    const r = el.getBoundingClientRect();
    if (r.width >= 2 && r.height >= 2 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw) {
      return r;
    }
    return null;
  }

  function querySelectorAllDeep(selector, root = document, results = []) {
    if (!root || !root.querySelectorAll) {
      return results;
    }
    for (const el of root.querySelectorAll(selector)) {
      if (el.id === "ladybird-vimium-ui-host") {
        continue;
      }
      results.push(el);
    }
    for (const el of root.querySelectorAll("*")) {
      if (el.id !== "ladybird-vimium-ui-host" && el.shadowRoot) {
        querySelectorAllDeep(selector, el.shadowRoot, results);
      }
    }
    return results;
  }

  function collectHintTargets(linksOnly) {
    const selector = linksOnly ? LINK_ONLY_SELECTOR : CLICKABLE_SELECTOR;
    const raw = querySelectorAllDeep(selector);
    const seen = new Set();
    const targets = [];

    for (const el of raw) {
      if (seen.has(el)) {
        continue;
      }
      seen.add(el);

      if (el.getAttribute("aria-disabled") === "true") {
        continue;
      }
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") {
        continue;
      }

      const rect = getFirstVisibleViewportRect(el);
      if (!rect) {
        continue;
      }

      const parentClickable = el.parentElement?.closest?.("a[href], button");
      if (parentClickable && parentClickable !== el && seen.has(parentClickable)) {
        const pr = parentClickable.getBoundingClientRect();
        if (Math.abs(pr.left - rect.left) < 4 && Math.abs(pr.top - rect.top) < 4) {
          continue;
        }
      }

      targets.push({ element: el, rect });
    }

    targets.sort((a, b) => {
      if (Math.abs(a.rect.top - b.rect.top) > 6) {
        return a.rect.top - b.rect.top;
      }
      return a.rect.left - b.rect.left;
    });

    return targets;
  }

  function generateHintLabels(count, chars) {
    if (count <= 0) {
      return [];
    }
    const alphabet = Array.from(new Set(chars.toLowerCase().split("")));
    if (alphabet.length < 2) {
      return [];
    }

    const labels = [""];
    let offset = 0;

    while (labels.length - offset < count || labels.length === 1) {
      const prefix = labels[offset];
      offset += 1;
      for (const ch of alphabet) {
        labels.push(prefix + ch);
      }
    }

    return labels.slice(offset, offset + count);
  }

  function clearHints() {
    if (hintsLayer) {
      hintsLayer.replaceChildren();
    }
    state.hints = [];
    state.hintInput = "";
    state.hintAction = null;
    if (state.mode === MODE.HINTS) {
      state.mode = MODE.NORMAL;
    }
    renderHud();
  }

  function updateHintBadges() {
    const prefix = state.hintInput;
    for (const hint of state.hints) {
      if (!hint.label.startsWith(prefix)) {
        hint.badge.classList.add("hidden");
        continue;
      }
      hint.badge.classList.remove("hidden");
      hint.badge.replaceChildren();
      if (prefix.length > 0) {
        const matched = document.createElement("span");
        matched.className = "lv-hint-matched";
        matched.textContent = hint.label.slice(0, prefix.length);
        hint.badge.append(matched);
      }
      hint.badge.append(document.createTextNode(hint.label.slice(prefix.length)));
    }
    renderHud();
  }

  function getLinkHref(el) {
    const link = el.closest?.("a[href], area[href]") || el;
    if (link && typeof link.href === "string" && link.href.length > 0) {
      return link.href;
    }
    const attr = link?.getAttribute?.("href");
    if (attr) {
      try {
        return new URL(attr, window.location.href).href;
      } catch {
        return attr;
      }
    }
    return null;
  }

  async function activateHintTarget(targetEl, action) {
    if (action === HINT_ACTION.YANK) {
      const href = getLinkHref(targetEl);
      if (!href) {
        renderHud("Element has no URL", 1500);
        return;
      }
      const ok = await copyToClipboard(href);
      renderHud(ok ? `Yanked ${href}` : "Failed to copy URL", 1800);
      return;
    }

    if (action === HINT_ACTION.NEW_TAB) {
      const href = getLinkHref(targetEl);
      if (href) {
        const res = await sendBackground({ type: "open-tab", url: href, active: false });
        if (res?.ok) {
          renderHud("Opened in background tab", 1200);
          return;
        }
        window.open(href, "_blank", "noopener");
        return;
      }
    }

    if (isEditableElement(targetEl)) {
      targetEl.focus();
      if (typeof targetEl.setSelectionRange === "function" && typeof targetEl.value === "string") {
        const len = targetEl.value.length;
        try {
          targetEl.setSelectionRange(len, len);
        } catch {
          // Ignore input types without selection support
        }
      }
      return;
    }

    targetEl.focus?.({ preventScroll: true });
    const mouseOpts = { bubbles: true, cancelable: true, view: window, button: 0 };
    targetEl.dispatchEvent(new MouseEvent("mouseover", mouseOpts));
    targetEl.dispatchEvent(new MouseEvent("mousedown", mouseOpts));
    targetEl.dispatchEvent(new MouseEvent("mouseup", mouseOpts));
    targetEl.click();
  }

  function startHints(action) {
    if (!ensureUi(true)) {
      return;
    }
    clearHints();

    const linksOnly = action === HINT_ACTION.NEW_TAB || action === HINT_ACTION.YANK;
    const targets = collectHintTargets(linksOnly);
    if (targets.length === 0) {
      renderHud(linksOnly ? "No visible links" : "No clickable elements", 1400);
      return;
    }

    const labels = generateHintLabels(targets.length, CONFIG.hintChars);
    const fragment = document.createDocumentFragment();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    state.hints = targets.map((target, idx) => {
      const label = labels[idx];
      const badge = document.createElement("div");
      badge.className = "lv-hint";
      badge.textContent = label;
      const left = Math.max(2, Math.min(vw - 28, Math.round(target.rect.left)));
      const top = Math.max(2, Math.min(vh - 20, Math.round(target.rect.top)));
      badge.style.left = `${left}px`;
      badge.style.top = `${top}px`;
      fragment.appendChild(badge);
      return { label, element: target.element, badge };
    });

    hintsLayer.appendChild(fragment);
    state.mode = MODE.HINTS;
    state.hintAction = action;
    state.hintInput = "";
    renderHud();
  }

  function handleHintKeyDown(event) {
    if (event.key === "Escape") {
      clearHints();
      consumeEvent(event);
      return;
    }

    if (event.ctrlKey || event.altKey || event.metaKey) {
      return;
    }

    if (event.key === "Backspace") {
      if (state.hintInput.length > 0) {
        state.hintInput = state.hintInput.slice(0, -1);
        updateHintBadges();
      }
      consumeEvent(event);
      return;
    }

    if (event.key.length !== 1) {
      return;
    }

    const ch = event.key.toLowerCase();
    consumeEvent(event);

    if (!CONFIG.hintChars.includes(ch)) {
      return;
    }

    const nextInput = state.hintInput + ch;
    const matches = state.hints.filter((h) => h.label.startsWith(nextInput));
    if (matches.length === 0) {
      return;
    }

    state.hintInput = nextInput;

    const exact = matches.find((h) => h.label === nextInput);
    if (exact && matches.length === 1) {
      const action = state.hintAction;
      const targetEl = exact.element;
      clearHints();
      activateHintTarget(targetEl, action);
      return;
    }

    updateHintBadges();
  }

  window.addEventListener(
    "scroll",
    () => {
      if (state.mode === MODE.HINTS) {
        clearHints();
      }
    },
    true
  );
  window.addEventListener("resize", () => {
    if (state.mode === MODE.HINTS) {
      clearHints();
    }
  });
  window.addEventListener("blur", () => {
    if (state.mode === MODE.HINTS) {
      clearHints();
    }
  });
  window.addEventListener(
    "mousedown",
    () => {
      if (state.mode === MODE.HINTS) {
        clearHints();
      }
    },
    true
  );

  // --- Scrolling helpers ---

  function isScrollable(el, axis) {
    if (!el || el === document || el === window) {
      return false;
    }
    const style = getComputedStyle(el);
    const overflow = axis === "y" ? style.overflowY : style.overflowX;
    if (overflow !== "auto" && overflow !== "scroll" && overflow !== "overlay") {
      return false;
    }
    return axis === "y"
      ? el.scrollHeight > el.clientHeight + 1
      : el.scrollWidth > el.clientWidth + 1;
  }

  function findScrollTarget(axis) {
    let el = getDeepActiveElement();
    while (el && el !== document.body && el !== document.documentElement) {
      if (isScrollable(el, axis)) {
        return el;
      }
      el = el.parentElement || el.getRootNode?.()?.host || null;
    }
    return document.scrollingElement || document.documentElement || document.body;
  }

  function scrollByDelta(dx, dy) {
    const axis = dy !== 0 ? "y" : "x";
    const target = findScrollTarget(axis);
    if (!target) {
      return;
    }
    const behavior = CONFIG.smoothScroll ? "smooth" : "instant";
    if (target === document.scrollingElement || target === document.documentElement || target === document.body) {
      window.scrollBy({ left: dx, top: dy, behavior });
    } else {
      target.scrollBy({ left: dx, top: dy, behavior });
    }
  }

  function scrollToEdge(edge) {
    const target = findScrollTarget("y");
    if (!target) {
      return;
    }
    const behavior = CONFIG.smoothScroll ? "smooth" : "instant";
    const top = edge === "top" ? 0 : target.scrollHeight;
    if (target === document.scrollingElement || target === document.documentElement || target === document.body) {
      window.scrollTo({ top, behavior });
    } else {
      target.scrollTo({ top, behavior });
    }
  }

  function getHalfPageHeight() {
    const target = findScrollTarget("y");
    const height =
      target && target !== document.scrollingElement && target !== document.documentElement && target !== document.body
        ? target.clientHeight
        : window.innerHeight;
    return Math.max(100, Math.floor(height * 0.5));
  }

  // --- Clipboard, URL & Page actions ---

  async function copyToClipboard(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback below
      }
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    (document.body || document.documentElement).appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  async function readFromClipboard() {
    if (navigator.clipboard?.readText) {
      try {
        return await navigator.clipboard.readText();
      } catch {
        return null;
      }
    }
    return null;
  }

  function normalizeNavigationInput(raw) {
    const text = raw.trim();
    if (!text) {
      return null;
    }
    if (/^(https?|file|about|ftp):/i.test(text)) {
      return text;
    }
    if (!/\s/.test(text) && (/^localhost(:\d+)?(\/|$)/i.test(text) || /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(text))) {
      return `https://${text}`;
    }
    return `${CONFIG.searchUrl}${encodeURIComponent(text)}`;
  }

  async function openUrl(url, newTab) {
    if (newTab) {
      await runBackgroundCommand({ type: "open-tab", url, active: true });
      return;
    }
    const res = await sendBackground({ type: "navigate-current", url });
    if (!res?.ok) {
      window.location.assign(url);
    }
  }

  async function openClipboard(newTab) {
    const text = await readFromClipboard();
    if (text === null) {
      renderHud("Clipboard read unavailable on this page", 1800);
      return;
    }
    const url = normalizeNavigationInput(text);
    if (!url) {
      renderHud("Clipboard is empty", 1400);
      return;
    }
    await openUrl(url, newTab);
  }

  function goUpUrl(steps) {
    try {
      const url = new URL(window.location.href);
      if (url.hash) {
        url.hash = "";
        steps -= 1;
      }
      if (steps > 0 && url.search) {
        url.search = "";
        steps -= 1;
      }
      if (steps > 0) {
        const segments = url.pathname.split("/").filter(Boolean);
        const remaining = segments.slice(0, Math.max(0, segments.length - steps));
        url.pathname = "/" + remaining.join("/");
      }
      if (url.href !== window.location.href) {
        window.location.assign(url.href);
      }
    } catch {
      // Ignore non-hierarchical URLs
    }
  }

  function goToRootUrl() {
    try {
      const url = new URL(window.location.href);
      const root = `${url.origin}/`;
      if (root !== window.location.href) {
        window.location.assign(root);
      }
    } catch {
      // Ignore non-hierarchical URLs
    }
  }

  function focusInput(indexOneBased) {
    const candidates = Array.from(
      document.querySelectorAll('input, textarea, [contenteditable=""], [contenteditable="true"]')
    ).filter((el) => isEditableElement(el) && isElementVisible(el));

    if (candidates.length === 0) {
      renderHud("No visible text input", 1500);
      return;
    }

    const idx = Math.min(Math.max(0, indexOneBased - 1), candidates.length - 1);
    const target = candidates[idx];
    target.scrollIntoView({ block: "center", inline: "nearest" });
    target.focus();
    if (typeof target.setSelectionRange === "function" && typeof target.value === "string") {
      const len = target.value.length;
      try {
        target.setSelectionRange(len, len);
      } catch {
        // Some input types (e.g. email/number) reject setSelectionRange
      }
    }
  }

  function reloadPage(bypassCache) {
    if (bypassCache) {
      sendBackground({ type: "reload", bypassCache: true }).then((res) => {
        if (!res?.ok) {
          window.location.reload();
        }
      });
      return;
    }
    window.location.reload();
  }

  // --- Named Actions & Customizable Keymap Compiler ---

  const ACTIONS = {
    scrollDown: (count) => scrollByDelta(0, CONFIG.scrollStep * count),
    scrollUp: (count) => scrollByDelta(0, -CONFIG.scrollStep * count),
    scrollLeft: (count) => scrollByDelta(-CONFIG.scrollStep * count, 0),
    scrollRight: (count) => scrollByDelta(CONFIG.scrollStep * count, 0),
    scrollHalfPageDown: (count) => scrollByDelta(0, getHalfPageHeight() * count),
    scrollHalfPageUp: (count) => scrollByDelta(0, -getHalfPageHeight() * count),
    scrollToTop: () => scrollToEdge("top"),
    scrollToBottom: () => scrollToEdge("bottom"),

    activateHints: () => startHints(HINT_ACTION.CURRENT_TAB),
    activateHintsNewTab: () => startHints(HINT_ACTION.NEW_TAB),
    yankLink: () => startHints(HINT_ACTION.YANK),

    enterFindMode: () => openFindBar(),
    findNext: (count) => stepFind(1, count),
    findPrevious: (count) => stepFind(-1, count),

    openVomnibar: () => openVomnibar("omni", false, ""),
    openVomnibarNewTab: () => openVomnibar("omni", true, ""),
    editUrl: () => openVomnibar("edit-url", false, window.location.href),
    editUrlNewTab: () => openVomnibar("edit-url", true, window.location.href),
    openBookmarks: () => openVomnibar("bookmarks", false, ""),
    openBookmarksNewTab: () => openVomnibar("bookmarks", true, ""),
    saveBookmark: () => openVomnibar("add-bookmark", false, document.title || window.location.href),
    switchTabs: () => openVomnibar("tabs", false, ""),

    setMark: () => {
      state.mode = MODE.MARK_SET;
      renderHud();
    },
    jumpMark: () => {
      state.mode = MODE.MARK_JUMP;
      renderHud();
    },

    goBack: (count) => window.history.go(-count),
    goForward: (count) => window.history.go(count),
    reload: () => reloadPage(false),
    hardReload: () => reloadPage(true),
    copyCurrentUrl: async () => {
      const url = window.location.href;
      const ok = await copyToClipboard(url);
      renderHud(ok ? `Yanked ${url}` : "Failed to copy URL", 1800);
    },
    openClipboard: () => openClipboard(false),
    openClipboardNewTab: () => openClipboard(true),
    goUp: (count) => goUpUrl(count),
    goToRoot: () => goToRootUrl(),
    focusInput: (count) => focusInput(count),

    previousTab: (count) => runBackgroundCommand({ type: "switch-tab-relative", delta: -count }),
    nextTab: (count) => runBackgroundCommand({ type: "switch-tab-relative", delta: count }),
    goToTabOrNext: (count, hasCount) =>
      hasCount
        ? runBackgroundCommand({ type: "switch-tab-index", index: count - 1 })
        : runBackgroundCommand({ type: "switch-tab-relative", delta: 1 }),
    firstTab: () => runBackgroundCommand({ type: "switch-tab-index", position: "first" }),
    lastTab: () => runBackgroundCommand({ type: "switch-tab-index", position: "last" }),
    visitPreviousTab: () => runBackgroundCommand({ type: "visit-previous-tab" }),
    newTab: () => runBackgroundCommand({ type: "open-tab", active: true }),
    closeTab: (count) => runBackgroundCommand({ type: "close-tab", count }),
    restoreTab: (count) => runBackgroundCommand({ type: "restore-tab", count }),
    duplicateTab: (count) => runBackgroundCommand({ type: "duplicate-tab", count }),
    moveTabLeft: (count) => runBackgroundCommand({ type: "move-tab", delta: -count }),
    moveTabRight: (count) => runBackgroundCommand({ type: "move-tab", delta: count }),
    togglePin: () => runBackgroundCommand({ type: "toggle-pin" }),
    toggleMute: () => runBackgroundCommand({ type: "toggle-mute" }),

    enterInsertMode: () => {
      state.manualInsert = true;
      state.mode = MODE.INSERT;
      renderHud();
    },
    toggleHelp: () => setHelpVisible(!state.helpVisible),
    openOptions: () => runBackgroundCommand({ type: "open-options" }),
  };

  const DEFAULT_KEY_BINDINGS = {
    j: "scrollDown",
    k: "scrollUp",
    h: "scrollLeft",
    l: "scrollRight",
    d: "scrollHalfPageDown",
    u: "scrollHalfPageUp",
    gg: "scrollToTop",
    G: "scrollToBottom",
    f: "activateHints",
    F: "activateHintsNewTab",
    yf: "yankLink",
    "/": "enterFindMode",
    n: "findNext",
    N: "findPrevious",
    o: "openVomnibar",
    O: "openVomnibarNewTab",
    ge: "editUrl",
    gE: "editUrlNewTab",
    b: "openBookmarks",
    B: "openBookmarksNewTab",
    gb: "saveBookmark",
    T: "switchTabs",
    m: "setMark",
    "`": "jumpMark",
    H: "goBack",
    L: "goForward",
    r: "reload",
    R: "hardReload",
    yy: "copyCurrentUrl",
    p: "openClipboard",
    P: "openClipboardNewTab",
    gu: "goUp",
    gU: "goToRoot",
    gi: "focusInput",
    J: "previousTab",
    gT: "previousTab",
    K: "nextTab",
    gt: "goToTabOrNext",
    g0: "firstTab",
    g$: "lastTab",
    "^": "visitPreviousTab",
    t: "newTab",
    x: "closeTab",
    X: "restoreTab",
    yt: "duplicateTab",
    "<<": "moveTabLeft",
    ">>": "moveTabRight",
    i: "enterInsertMode",
    "?": "toggleHelp",
    "g?": "toggleHelp",
    "g,": "openOptions",
  };

  const DEFAULT_ALT_BINDINGS = {
    p: "togglePin",
    m: "toggleMute",
  };

  let activeCommands = {};
  let activeAltCommands = {};
  let activePrefixes = new Set();

  function parseAltKeyToken(token) {
    const match = /^<a-([^>\s])>$/i.exec(token);
    return match ? match[1].toLowerCase() : null;
  }

  function compileKeymaps() {
    const keyMap = { ...DEFAULT_KEY_BINDINGS };
    const altMap = { ...DEFAULT_ALT_BINDINGS };

    const lines = String(CONFIG.customKeyMappings || "").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith('"')) {
        continue;
      }
      const parts = line.split(/\s+/);
      const verb = parts[0];

      if (verb === "unmapAll") {
        for (const k of Object.keys(keyMap)) {
          delete keyMap[k];
        }
        for (const k of Object.keys(altMap)) {
          delete altMap[k];
        }
        continue;
      }

      if (verb === "unmap" && parts.length >= 2) {
        const keyToken = parts[1];
        const altChar = parseAltKeyToken(keyToken);
        if (altChar) {
          delete altMap[altChar];
        } else {
          delete keyMap[keyToken];
        }
        continue;
      }

      if (verb === "map" && parts.length >= 3) {
        const sourceToken = parts[1];
        const targetToken = parts[2];
        let actionName = null;
        if (Object.prototype.hasOwnProperty.call(ACTIONS, targetToken)) {
          actionName = targetToken;
        } else {
          const targetAlt = parseAltKeyToken(targetToken);
          if (targetAlt && Object.prototype.hasOwnProperty.call(DEFAULT_ALT_BINDINGS, targetAlt)) {
            actionName = DEFAULT_ALT_BINDINGS[targetAlt];
          } else if (Object.prototype.hasOwnProperty.call(DEFAULT_KEY_BINDINGS, targetToken)) {
            actionName = DEFAULT_KEY_BINDINGS[targetToken];
          }
        }
        if (!actionName) {
          continue;
        }
        const sourceAlt = parseAltKeyToken(sourceToken);
        if (sourceAlt) {
          altMap[sourceAlt] = actionName;
        } else {
          keyMap[sourceToken] = actionName;
        }
      }
    }

    activeCommands = {};
    for (const [seq, actionName] of Object.entries(keyMap)) {
      if (ACTIONS[actionName]) {
        activeCommands[seq] = ACTIONS[actionName];
      }
    }

    activeAltCommands = {};
    for (const [ch, actionName] of Object.entries(altMap)) {
      if (ACTIONS[actionName]) {
        activeAltCommands[ch] = ACTIONS[actionName];
      }
    }

    activePrefixes = new Set();
    for (const seq of Object.keys(activeCommands)) {
      for (let i = 1; i < seq.length; i += 1) {
        activePrefixes.add(seq.slice(0, i));
      }
    }
  }

  function applySettings(settings) {
    if (!settings || typeof settings !== "object") {
      return;
    }
    if (typeof settings.scrollStep === "number") {
      CONFIG.scrollStep = settings.scrollStep;
    }
    if (typeof settings.smoothScroll === "boolean") {
      CONFIG.smoothScroll = settings.smoothScroll;
    }
    if (typeof settings.hintChars === "string" && settings.hintChars.length >= 2) {
      CONFIG.hintChars = settings.hintChars;
    }
    if (typeof settings.searchUrl === "string" && settings.searchUrl.trim()) {
      CONFIG.searchUrl = settings.searchUrl.trim();
    }
    if (typeof settings.customKeyMappings === "string") {
      CONFIG.customKeyMappings = settings.customKeyMappings;
    }
    if (Array.isArray(settings.exclusionRules)) {
      CONFIG.exclusionRules = settings.exclusionRules;
    }
    compileKeymaps();
    rebuildExclusionRules();
  }

  compileKeymaps();
  rebuildExclusionRules();

  async function loadInitialSettings(attempt = 0) {
    const res = await sendBackground({ type: "get-settings" });
    if (res?.ok && res.settings) {
      applySettings(res.settings);
      return;
    }
    if (attempt < 3) {
      setTimeout(() => loadInitialSettings(attempt + 1), 250 * (attempt + 1));
    }
  }
  loadInitialSettings();

  if (ext?.runtime?.onMessage) {
    ext.runtime.onMessage.addListener((message) => {
      if (message && message.type === "settings-updated" && message.settings) {
        applySettings(message.settings);
      }
    });
  }

  // --- Key sequence engine ---

  function resetSequence() {
    state.keyBuffer = "";
    state.countBuffer = "";
    if (state.sequenceTimer) {
      clearTimeout(state.sequenceTimer);
      state.sequenceTimer = null;
    }
    renderHud();
  }

  function scheduleSequenceReset() {
    if (state.sequenceTimer) {
      clearTimeout(state.sequenceTimer);
    }
    state.sequenceTimer = setTimeout(resetSequence, CONFIG.sequenceTimeoutMs);
  }

  function consumeEvent(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function isQuestionMarkKey(event) {
    return event.key === "?" || (event.code === "Slash" && event.shiftKey);
  }

  function handleEscape(event) {
    if (state.mode === MODE.HINTS) {
      clearHints();
      consumeEvent(event);
      return;
    }

    if (state.mode === MODE.VOMNIBAR) {
      closeVomnibar();
      consumeEvent(event);
      return;
    }

    if (state.mode === MODE.FIND) {
      closeFindBar(true);
      consumeEvent(event);
      return;
    }

    if (state.mode === MODE.MARK_SET || state.mode === MODE.MARK_JUMP) {
      state.mode = MODE.NORMAL;
      renderHud();
      consumeEvent(event);
      return;
    }

    if (state.helpVisible) {
      setHelpVisible(false);
      consumeEvent(event);
      return;
    }

    if (state.manualInsert) {
      state.manualInsert = false;
      state.mode = MODE.NORMAL;
      renderHud();
      consumeEvent(event);
      return;
    }

    const active = getDeepActiveElement();
    if (isEditableElement(active)) {
      active.blur();
      consumeEvent(event);
      return;
    }

    if (state.keyBuffer || state.countBuffer) {
      resetSequence();
      consumeEvent(event);
    }
  }

  function onKeyDown(event) {
    if (event.isComposing || event.key === "Process") {
      return;
    }

    syncUrlState();
    if (state.siteDisabled) {
      return;
    }

    if (state.mode === MODE.VOMNIBAR || state.mode === MODE.FIND) {
      if (event.key === "Escape") {
        handleEscape(event);
      }
      return;
    }

    if (state.mode === MODE.HINTS) {
      handleHintKeyDown(event);
      return;
    }

    if (state.mode === MODE.MARK_SET || state.mode === MODE.MARK_JUMP) {
      handleMarkKeyDown(event);
      return;
    }

    if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.metaKey) {
      handleEscape(event);
      return;
    }

    if (state.helpVisible) {
      if (isQuestionMarkKey(event) && !event.ctrlKey && !event.altKey && !event.metaKey) {
        setHelpVisible(false);
        consumeEvent(event);
      }
      return;
    }

    if (isInsertActive(event)) {
      return;
    }

    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const altKey = event.key?.toLowerCase();
      if (altKey && Object.prototype.hasOwnProperty.call(activeAltCommands, altKey)) {
        resetSequence();
        consumeEvent(event);
        activeAltCommands[altKey]();
      }
      return;
    }

    if (event.ctrlKey || event.altKey || event.metaKey) {
      return;
    }

    const key = isQuestionMarkKey(event) ? "?" : event.key;
    if (!key || key.length !== 1) {
      return;
    }

    if (state.keyBuffer === "" && state.passKeys.has(key)) {
      return;
    }

    if (state.keyBuffer === "" && /^[0-9]$/.test(key)) {
      if (key !== "0" || state.countBuffer !== "") {
        state.countBuffer += key;
        scheduleSequenceReset();
        renderHud();
        consumeEvent(event);
        return;
      }
    }

    const nextSeq = state.keyBuffer + key;

    if (Object.prototype.hasOwnProperty.call(activeCommands, nextSeq)) {
      const hasCount = state.countBuffer !== "";
      const count = hasCount ? Math.max(1, parseInt(state.countBuffer, 10)) : 1;
      const command = activeCommands[nextSeq];
      resetSequence();
      consumeEvent(event);
      command(count, hasCount);
      return;
    }

    if (activePrefixes.has(nextSeq)) {
      state.keyBuffer = nextSeq;
      scheduleSequenceReset();
      renderHud();
      consumeEvent(event);
      return;
    }

    if (state.keyBuffer || state.countBuffer) {
      resetSequence();
    }
  }

  window.addEventListener("keydown", onKeyDown, true);
})();
