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
  };

  const MODE = {
    NORMAL: "normal",
    INSERT: "insert",
    HINTS: "hints",
  };

  const HINT_ACTION = {
    CURRENT_TAB: "current-tab",
    NEW_TAB: "new-tab",
    YANK: "yank",
  };

  const HELP_ENTRIES = [
    ["j / k", "Scroll down / up"],
    ["h / l", "Scroll left / right"],
    ["d / u", "Scroll half-page down / up"],
    ["gg / G", "Scroll to top / bottom"],
    ["f / F", "Link hints (current tab / new background tab)"],
    ["yf", "Copy link URL via hints"],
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
  };

  // --- Background messaging helper ---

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
      renderHud(res.message, 1500);
    }
    return res;
  }

  // --- Editable element detection (including open Shadow DOM) ---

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

  function isInsertActive() {
    return state.manualInsert || isEditableElement(getDeepActiveElement());
  }

  // --- Shadow DOM UI Host (HUD, Help Overlay, Link Hints) ---

  let uiHost = null;
  let uiShadow = null;
  let hudBadge = null;
  let helpOverlay = null;
  let hintsLayer = null;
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
    const subtitle = document.createElement("span");
    subtitle.textContent = "Press ? or Esc to close";
    heading.append(subtitle);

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
        background: rgba(24, 24, 27, 0.92);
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
      .lv-hud.visible {
        display: block;
      }
      .lv-hud.insert {
        border-color: #60a5fa;
        color: #bfdbfe;
      }
      .lv-hud.hints {
        border-color: #eab308;
        color: #fef08a;
      }
      .lv-hints-layer {
        position: fixed;
        top: 0;
        left: 0;
        width: 100vw;
        height: 100vh;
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
      .lv-hint.hidden {
        display: none;
      }
      .lv-hint-matched {
        color: #a16207;
        opacity: 0.65;
      }
      .lv-help-backdrop {
        position: fixed;
        top: 0;
        left: 0;
        width: 100vw;
        height: 100vh;
        z-index: 2147483646;
        background: rgba(0, 0, 0, 0.58);
        display: none;
        align-items: center;
        justify-content: center;
        pointer-events: auto;
      }
      .lv-help-backdrop.visible {
        display: flex;
      }
      .lv-help-dialog {
        background: #18181b;
        color: #f4f4f5;
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 10px;
        padding: 18px 22px;
        width: min(600px, 90vw);
        max-height: 82vh;
        overflow: auto;
        font: 13px/1.5 system-ui, -apple-system, sans-serif;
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
      }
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
      .lv-help-grid div {
        color: #d4d4d8;
      }
    `;

    hintsLayer = document.createElement("div");
    hintsLayer.className = "lv-hints-layer";

    hudBadge = document.createElement("div");
    hudBadge.className = "lv-hud";

    helpOverlay = buildHelpDialog();

    uiShadow.append(style, hintsLayer, hudBadge, helpOverlay);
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
      if (event.data && event.data.__ladybirdVimium === true && event.data.action === "toggle-help") {
        setHelpVisible(!state.helpVisible);
      }
    });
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
    if (newTab) {
      await runBackgroundCommand({ type: "open-tab", url, active: true });
    } else {
      const res = await sendBackground({ type: "navigate-current", url });
      if (!res?.ok) {
        window.location.assign(url);
      }
    }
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

  // --- Keymap & sequence dispatch ---

  const COMMANDS = {
    // Scrolling
    j: (count) => scrollByDelta(0, CONFIG.scrollStep * count),
    k: (count) => scrollByDelta(0, -CONFIG.scrollStep * count),
    h: (count) => scrollByDelta(-CONFIG.scrollStep * count, 0),
    l: (count) => scrollByDelta(CONFIG.scrollStep * count, 0),
    d: (count) => scrollByDelta(0, getHalfPageHeight() * count),
    u: (count) => scrollByDelta(0, -getHalfPageHeight() * count),
    gg: () => scrollToEdge("top"),
    G: () => scrollToEdge("bottom"),

    // Link hints
    f: () => startHints(HINT_ACTION.CURRENT_TAB),
    F: () => startHints(HINT_ACTION.NEW_TAB),
    yf: () => startHints(HINT_ACTION.YANK),

    // History & page actions
    H: (count) => window.history.go(-count),
    L: (count) => window.history.go(count),
    r: () => reloadPage(false),
    R: () => reloadPage(true),
    yy: async () => {
      const url = window.location.href;
      const ok = await copyToClipboard(url);
      renderHud(ok ? `Yanked ${url}` : "Failed to copy URL", 1800);
    },
    p: () => openClipboard(false),
    P: () => openClipboard(true),
    gu: (count) => goUpUrl(count),
    gU: () => goToRootUrl(),
    gi: (count) => focusInput(count),

    // Tab & session control
    J: (count) => runBackgroundCommand({ type: "switch-tab-relative", delta: -count }),
    gT: (count) => runBackgroundCommand({ type: "switch-tab-relative", delta: -count }),
    K: (count) => runBackgroundCommand({ type: "switch-tab-relative", delta: count }),
    gt: (count, hasCount) =>
      hasCount
        ? runBackgroundCommand({ type: "switch-tab-index", index: count - 1 })
        : runBackgroundCommand({ type: "switch-tab-relative", delta: 1 }),
    g0: () => runBackgroundCommand({ type: "switch-tab-index", position: "first" }),
    g$: () => runBackgroundCommand({ type: "switch-tab-index", position: "last" }),
    "^": () => runBackgroundCommand({ type: "visit-previous-tab" }),
    t: () => runBackgroundCommand({ type: "open-tab", active: true }),
    x: (count) => runBackgroundCommand({ type: "close-tab", count }),
    X: (count) => runBackgroundCommand({ type: "restore-tab", count }),
    yt: (count) => runBackgroundCommand({ type: "duplicate-tab", count }),
    "<<": (count) => runBackgroundCommand({ type: "move-tab", delta: -count }),
    ">>": (count) => runBackgroundCommand({ type: "move-tab", delta: count }),

    // Modes & help
    i: () => {
      state.manualInsert = true;
      state.mode = MODE.INSERT;
      renderHud();
    },
    "?": () => setHelpVisible(!state.helpVisible),
    "g?": () => setHelpVisible(!state.helpVisible),
  };

  const ALT_COMMANDS = {
    p: () => runBackgroundCommand({ type: "toggle-pin" }),
    m: () => runBackgroundCommand({ type: "toggle-mute" }),
  };

  const PREFIXES = new Set();
  for (const seq of Object.keys(COMMANDS)) {
    for (let i = 1; i < seq.length; i += 1) {
      PREFIXES.add(seq.slice(0, i));
    }
  }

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

    if (state.mode === MODE.HINTS) {
      handleHintKeyDown(event);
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

    if (isInsertActive()) {
      return;
    }

    // Specific Alt+key tab commands (Alt+p pin, Alt+m mute) without hijacking browser Alt shortcuts.
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const altKey = event.key?.toLowerCase();
      if (altKey && Object.prototype.hasOwnProperty.call(ALT_COMMANDS, altKey)) {
        resetSequence();
        consumeEvent(event);
        ALT_COMMANDS[altKey]();
      }
      return;
    }

    // Never hijack browser/OS modifier shortcuts (Ctrl, Alt, Meta).
    if (event.ctrlKey || event.altKey || event.metaKey) {
      return;
    }

    const key = isQuestionMarkKey(event) ? "?" : event.key;
    if (!key || key.length !== 1) {
      return;
    }

    // Accumulate numeric count prefix before any command characters.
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

    if (Object.prototype.hasOwnProperty.call(COMMANDS, nextSeq)) {
      const hasCount = state.countBuffer !== "";
      const count = hasCount ? Math.max(1, parseInt(state.countBuffer, 10)) : 1;
      const command = COMMANDS[nextSeq];
      resetSequence();
      consumeEvent(event);
      command(count, hasCount);
      return;
    }

    if (PREFIXES.has(nextSeq)) {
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
