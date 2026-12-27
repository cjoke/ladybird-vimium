"use strict";

const ext = globalThis.browser ?? globalThis.chrome;

const DEFAULT_SETTINGS = {
  scrollStep: 60,
  smoothScroll: false,
  hintChars: "sadfjklewcmpgh",
  searchUrl: "https://duckduckgo.com/?q=",
  customKeyMappings: "",
  exclusionRules: [],
};

// Track current & previously active tab per window for the `^` command.
const windowTabHistory = new Map();

function recordActiveTab(windowId, tabId) {
  if (typeof windowId !== "number" || typeof tabId !== "number") {
    return;
  }
  const entry = windowTabHistory.get(windowId) || { current: null, previous: null };
  if (entry.current !== tabId) {
    entry.previous = entry.current;
    entry.current = tabId;
    windowTabHistory.set(windowId, entry);
  }
}

if (ext.tabs?.onActivated) {
  ext.tabs.onActivated.addListener(({ tabId, windowId }) => {
    recordActiveTab(windowId, tabId);
  });
}

if (ext.tabs?.onRemoved) {
  ext.tabs.onRemoved.addListener((tabId, removeInfo) => {
    const entry = windowTabHistory.get(removeInfo?.windowId);
    if (!entry) {
      return;
    }
    if (entry.previous === tabId) {
      entry.previous = null;
    }
    if (entry.current === tabId) {
      entry.current = null;
    }
  });
}

async function getWindowTabsAndSender(sender) {
  const senderTab = sender?.tab;
  if (!senderTab || typeof senderTab.id !== "number") {
    throw new Error("No sender tab");
  }
  recordActiveTab(senderTab.windowId, senderTab.id);

  const query =
    typeof senderTab.windowId === "number" ? { windowId: senderTab.windowId } : { currentWindow: true };
  const tabs = await ext.tabs.query(query);
  tabs.sort((a, b) => a.index - b.index);

  const currentIdx = tabs.findIndex((t) => t.id === senderTab.id);
  const currentTab = currentIdx >= 0 ? tabs[currentIdx] : senderTab;
  return { tabs, currentIdx, currentTab };
}

function wrapIndex(index, length) {
  return ((index % length) + length) % length;
}

// --- Storage & Settings helpers ---

async function getStorageKey(key, fallback) {
  if (!ext.storage?.local?.get) {
    return fallback;
  }
  try {
    const data = await ext.storage.local.get(key);
    return data && data[key] !== undefined ? data[key] : fallback;
  } catch {
    return fallback;
  }
}

async function setStorageKey(key, value) {
  if (!ext.storage?.local?.set) {
    throw new Error("storage.local unavailable");
  }
  await ext.storage.local.set({ [key]: value });
}

function sanitizeSettings(raw) {
  const input = raw && typeof raw === "object" ? raw : {};
  const stepNum = Number(input.scrollStep);
  const scrollStep = Number.isFinite(stepNum) ? Math.max(10, Math.min(400, Math.round(stepNum))) : DEFAULT_SETTINGS.scrollStep;

  const rawHintChars = typeof input.hintChars === "string" ? input.hintChars.toLowerCase().replace(/\s+/g, "") : "";
  const uniqueHintChars = Array.from(new Set(rawHintChars.split(""))).join("");
  const hintChars = uniqueHintChars.length >= 2 ? uniqueHintChars : DEFAULT_SETTINGS.hintChars;

  const searchUrl =
    typeof input.searchUrl === "string" && input.searchUrl.trim().length > 0
      ? input.searchUrl.trim()
      : DEFAULT_SETTINGS.searchUrl;

  const customKeyMappings = typeof input.customKeyMappings === "string" ? input.customKeyMappings : "";

  const exclusionRules = Array.isArray(input.exclusionRules)
    ? input.exclusionRules
        .filter((r) => r && typeof r.pattern === "string" && r.pattern.trim().length > 0)
        .map((r) => ({
          pattern: r.pattern.trim(),
          passKeys: typeof r.passKeys === "string" ? r.passKeys.trim() : "",
        }))
    : [];

  return {
    scrollStep,
    smoothScroll: Boolean(input.smoothScroll),
    hintChars,
    searchUrl,
    customKeyMappings,
    exclusionRules,
  };
}

async function loadSettings() {
  const stored = await getStorageKey("settings", null);
  return sanitizeSettings(stored);
}

async function broadcastSettings(settings) {
  if (!ext.tabs?.query || !ext.tabs?.sendMessage) {
    return;
  }
  try {
    const tabs = await ext.tabs.query({});
    await Promise.all(
      tabs.map((tab) =>
        tab.id != null
          ? ext.tabs.sendMessage(tab.id, { type: "settings-updated", settings }).catch(() => {})
          : Promise.resolve()
      )
    );
  } catch {
    // Ignore broadcast failures
  }
}

function matchesQueryTerms(haystack, terms) {
  if (terms.length === 0) {
    return true;
  }
  const lower = haystack.toLowerCase();
  return terms.every((term) => lower.includes(term));
}

function scoreResult(title, url, terms, baseBoost = 0) {
  let score = baseBoost;
  const lowerTitle = (title || "").toLowerCase();
  const lowerUrl = (url || "").toLowerCase();
  for (const term of terms) {
    if (lowerTitle.startsWith(term)) {
      score += 40;
    } else if (lowerTitle.includes(term)) {
      score += 20;
    }
    if (lowerUrl.includes(term)) {
      score += 10;
    }
  }
  return score;
}

async function queryMergedBookmarks(query) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const customList = await getStorageKey("customBookmarks", []);
  const results = [];
  const seenUrls = new Set();

  if (Array.isArray(customList)) {
    const sorted = [...customList].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    for (const item of sorted) {
      if (!item?.url) {
        continue;
      }
      if (!matchesQueryTerms(`${item.title || ""} ${item.url}`, terms)) {
        continue;
      }
      seenUrls.add(item.url);
      results.push({
        kind: "bookmark",
        source: "saved",
        custom: true,
        title: item.title || item.url,
        url: item.url,
        score: scoreResult(item.title, item.url, terms, 35),
      });
    }
  }

  if (ext.bookmarks) {
    let nativeItems = [];
    try {
      if (query.trim()) {
        nativeItems = (await ext.bookmarks.search(query.trim())) || [];
      } else if (ext.bookmarks.getRecent) {
        nativeItems = (await ext.bookmarks.getRecent(50)) || [];
      }
    } catch {
      nativeItems = [];
    }

    for (const item of nativeItems) {
      if (!item?.url || seenUrls.has(item.url)) {
        continue;
      }
      if (!matchesQueryTerms(`${item.title || ""} ${item.url}`, terms)) {
        continue;
      }
      seenUrls.add(item.url);
      results.push({
        kind: "bookmark",
        source: "bookmark",
        custom: false,
        title: item.title || item.url,
        url: item.url,
        score: scoreResult(item.title, item.url, terms, 30),
      });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results;
}

async function queryOpenTabs(query, sender) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const senderWindowId = sender?.tab?.windowId;
  const senderTabId = sender?.tab?.id;
  const tabs = await ext.tabs.query(
    typeof senderWindowId === "number" ? { windowId: senderWindowId } : { currentWindow: true }
  );
  tabs.sort((a, b) => a.index - b.index);

  const results = [];
  for (const tab of tabs) {
    const title = tab.title || tab.url || "Untitled";
    const url = tab.url || "";
    if (!matchesQueryTerms(`${title} ${url}`, terms)) {
      continue;
    }
    results.push({
      kind: "tab",
      source: tab.id === senderTabId ? "current tab" : "tab",
      tabId: tab.id,
      windowId: tab.windowId,
      title,
      url,
      active: tab.id === senderTabId,
      pinned: Boolean(tab.pinned),
      score: scoreResult(title, url, terms, tab.id === senderTabId ? 15 : 45),
    });
  }
  if (terms.length > 0) {
    results.sort((a, b) => b.score - a.score);
  }
  return results;
}

async function queryHistory(query) {
  if (!ext.history?.search) {
    return [];
  }
  const trimmed = query.trim();
  const terms = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  try {
    const items =
      (await ext.history.search({
        text: trimmed,
        startTime: 0,
        maxResults: 30,
      })) || [];
    return items
      .filter((item) => item?.url)
      .map((item) => ({
        kind: "history",
        source: "history",
        title: item.title || item.url,
        url: item.url,
        score: scoreResult(item.title, item.url, terms, 15 + Math.min(15, item.visitCount || 0)),
      }));
  } catch {
    return [];
  }
}

const HANDLERS = {
  async "get-settings"() {
    const settings = await loadSettings();
    return { ok: true, settings };
  },

  async "get-options-state"() {
    const [settings, customBookmarks, globalMarks] = await Promise.all([
      loadSettings(),
      getStorageKey("customBookmarks", []),
      getStorageKey("globalMarks", {}),
    ]);
    return { ok: true, settings, customBookmarks, globalMarks };
  },

  async "save-settings"(message) {
    const settings = sanitizeSettings(message.settings);
    await setStorageKey("settings", settings);
    await broadcastSettings(settings);
    return { ok: true, settings };
  },

  async "reset-settings"() {
    const settings = sanitizeSettings(DEFAULT_SETTINGS);
    await setStorageKey("settings", settings);
    await broadcastSettings(settings);
    return { ok: true, settings };
  },

  async "open-options"(_message, sender) {
    const url = ext.runtime.getURL("options.html");
    const createProps = { url, active: true };
    if (sender?.tab && typeof sender.tab.windowId === "number") {
      createProps.windowId = sender.tab.windowId;
    }
    await ext.tabs.create(createProps);
    return { ok: true };
  },

  async reload(message, sender) {
    const tabId = sender?.tab?.id;
    if (tabId == null) {
      return { ok: false, error: "No sender tab" };
    }
    await ext.tabs.reload(tabId, { bypassCache: Boolean(message.bypassCache) });
    return { ok: true };
  },

  async "open-tab"(message, sender) {
    const createProps = {
      active: message.active !== undefined ? Boolean(message.active) : true,
    };
    if (typeof message.url === "string" && message.url.length > 0) {
      createProps.url = message.url;
    }
    if (sender?.tab) {
      if (typeof sender.tab.windowId === "number") {
        createProps.windowId = sender.tab.windowId;
      }
      if (message.adjacent !== false && typeof sender.tab.index === "number") {
        createProps.index = sender.tab.index + 1;
      }
      if (typeof sender.tab.id === "number") {
        createProps.openerTabId = sender.tab.id;
      }
    }
    const tab = await ext.tabs.create(createProps);
    return { ok: true, tabId: tab?.id };
  },

  async "navigate-current"(message, sender) {
    const tabId = sender?.tab?.id;
    const url = typeof message.url === "string" ? message.url : "";
    if (tabId == null || !url) {
      return { ok: false, error: "Missing tab or URL" };
    }
    await ext.tabs.update(tabId, { url });
    return { ok: true };
  },

  async "activate-tab"(message) {
    const tabId = Number(message.tabId);
    if (!Number.isFinite(tabId)) {
      return { ok: false, error: "Invalid tabId" };
    }
    await ext.tabs.update(tabId, { active: true });
    return { ok: true };
  },

  async "switch-tab-relative"(message, sender) {
    const { tabs, currentIdx } = await getWindowTabsAndSender(sender);
    if (tabs.length <= 1 || currentIdx < 0) {
      return { ok: true };
    }
    const delta = Number(message.delta) || 0;
    const targetIdx = wrapIndex(currentIdx + delta, tabs.length);
    await ext.tabs.update(tabs[targetIdx].id, { active: true });
    return { ok: true };
  },

  async "switch-tab-index"(message, sender) {
    const { tabs } = await getWindowTabsAndSender(sender);
    if (tabs.length === 0) {
      return { ok: false, error: "No tabs" };
    }
    let targetIdx;
    if (message.position === "first") {
      targetIdx = 0;
    } else if (message.position === "last") {
      targetIdx = tabs.length - 1;
    } else {
      const requested = Number(message.index) || 0;
      targetIdx = Math.max(0, Math.min(tabs.length - 1, requested));
    }
    await ext.tabs.update(tabs[targetIdx].id, { active: true });
    return { ok: true };
  },

  async "visit-previous-tab"(_message, sender) {
    const senderTab = sender?.tab;
    if (!senderTab || typeof senderTab.windowId !== "number") {
      return { ok: false, message: "No previous tab" };
    }
    const entry = windowTabHistory.get(senderTab.windowId);
    const prevId = entry?.previous;
    if (prevId == null || prevId === senderTab.id) {
      return { ok: false, message: "No previous tab" };
    }
    try {
      await ext.tabs.get(prevId);
      await ext.tabs.update(prevId, { active: true });
      return { ok: true };
    } catch {
      entry.previous = null;
      return { ok: false, message: "Previous tab was closed" };
    }
  },

  async "close-tab"(message, sender) {
    const { tabs, currentIdx, currentTab } = await getWindowTabsAndSender(sender);
    if (currentTab.pinned) {
      return { ok: false, message: "Tab is pinned (Alt+p to unpin)" };
    }
    const count = Math.max(1, Math.min(Number(message.count) || 1, 20));
    const toClose = [];
    for (let i = currentIdx; i < tabs.length && toClose.length < count; i += 1) {
      if (!tabs[i].pinned) {
        toClose.push(tabs[i].id);
      }
    }
    if (toClose.length === 0) {
      return { ok: false, message: "No unpinned tab to close" };
    }
    await ext.tabs.remove(toClose);
    return { ok: true };
  },

  async "restore-tab"(message) {
    if (!ext.sessions?.restore) {
      return { ok: false, message: "sessions.restore not available" };
    }
    const count = Math.max(1, Math.min(Number(message.count) || 1, 10));
    let restored = 0;
    for (let i = 0; i < count; i += 1) {
      try {
        await ext.sessions.restore();
        restored += 1;
      } catch {
        break;
      }
    }
    if (restored === 0) {
      return { ok: false, message: "No recently closed tab" };
    }
    return { ok: true, restored };
  },

  async "duplicate-tab"(message, sender) {
    const tabId = sender?.tab?.id;
    if (tabId == null) {
      return { ok: false, error: "No sender tab" };
    }
    const count = Math.max(1, Math.min(Number(message.count) || 1, 5));
    for (let i = 0; i < count; i += 1) {
      await ext.tabs.duplicate(tabId);
    }
    return { ok: true };
  },

  async "move-tab"(message, sender) {
    const { tabs, currentIdx, currentTab } = await getWindowTabsAndSender(sender);
    if (tabs.length <= 1 || currentIdx < 0) {
      return { ok: true };
    }
    const delta = Number(message.delta) || 0;
    const pinnedCount = tabs.filter((t) => t.pinned).length;
    const minIdx = currentTab.pinned ? 0 : pinnedCount;
    const maxIdx = currentTab.pinned ? Math.max(0, pinnedCount - 1) : tabs.length - 1;
    const targetIdx = Math.max(minIdx, Math.min(maxIdx, currentIdx + delta));
    if (targetIdx !== currentIdx) {
      await ext.tabs.move(currentTab.id, { index: targetIdx });
    }
    return { ok: true };
  },

  async "toggle-pin"(_message, sender) {
    const { currentTab } = await getWindowTabsAndSender(sender);
    const pinned = !currentTab.pinned;
    await ext.tabs.update(currentTab.id, { pinned });
    return { ok: true, message: pinned ? "Pinned tab" : "Unpinned tab" };
  },

  async "toggle-mute"(_message, sender) {
    const { currentTab } = await getWindowTabsAndSender(sender);
    const muted = !currentTab.mutedInfo?.muted;
    await ext.tabs.update(currentTab.id, { muted });
    return { ok: true, message: muted ? "Muted tab" : "Unmuted tab" };
  },

  async "vomnibar-search"(message, sender) {
    const mode = message.mode || "omni";
    const query = typeof message.query === "string" ? message.query : "";

    if (mode === "tabs") {
      const items = await queryOpenTabs(query, sender);
      return { ok: true, items: items.slice(0, 20) };
    }

    if (mode === "bookmarks") {
      const items = await queryMergedBookmarks(query);
      return { ok: true, items: items.slice(0, 25) };
    }

    const [tabs, bookmarks, history] = await Promise.all([
      queryOpenTabs(query, sender).catch(() => []),
      queryMergedBookmarks(query).catch(() => []),
      queryHistory(query).catch(() => []),
    ]);

    const seen = new Set();
    const combined = [];
    for (const item of [...bookmarks, ...tabs, ...history]) {
      if (!item.url) {
        continue;
      }
      if (item.kind === "tab" && item.active && !query.trim()) {
        continue;
      }
      if (seen.has(item.url)) {
        continue;
      }
      seen.add(item.url);
      combined.push(item);
    }
    combined.sort((a, b) => b.score - a.score);
    return { ok: true, items: combined.slice(0, 14) };
  },

  async "bookmark-add"(message) {
    const url = typeof message.url === "string" ? message.url.trim() : "";
    const title = (typeof message.title === "string" ? message.title.trim() : "") || url;
    if (!url) {
      return { ok: false, message: "Missing URL to bookmark" };
    }

    if (ext.bookmarks?.create) {
      try {
        await ext.bookmarks.create({ title, url });
        return { ok: true, storage: "native", message: `Bookmarked: ${title}` };
      } catch {
        // Fall back to extension storage.local below.
      }
    }

    const existing = await getStorageKey("customBookmarks", []);
    const list = Array.isArray(existing) ? existing.filter((b) => b && b.url !== url) : [];
    list.unshift({
      title,
      url,
      createdAt: Date.now(),
    });
    await setStorageKey("customBookmarks", list);
    return { ok: true, storage: "local", message: `Bookmarked: ${title}` };
  },

  async "bookmark-remove"(message) {
    const url = typeof message.url === "string" ? message.url.trim() : "";
    if (!url) {
      return { ok: false, message: "Missing URL" };
    }
    const existing = await getStorageKey("customBookmarks", []);
    if (!Array.isArray(existing)) {
      return { ok: false, message: "Bookmark not found" };
    }
    const next = existing.filter((b) => b && b.url !== url);
    if (next.length === existing.length) {
      return { ok: false, message: "Browser bookmark must be removed in Ladybird" };
    }
    await setStorageKey("customBookmarks", next);
    return { ok: true, message: "Removed bookmark" };
  },

  async "mark-set"(message) {
    const key = typeof message.key === "string" ? message.key : "";
    const url = typeof message.url === "string" ? message.url : "";
    if (!key || !url) {
      return { ok: false, message: "Invalid mark" };
    }
    const marks = await getStorageKey("globalMarks", {});
    const updated = marks && typeof marks === "object" ? { ...marks } : {};
    updated[key] = {
      url,
      title: message.title || url,
      scrollX: Number(message.scrollX) || 0,
      scrollY: Number(message.scrollY) || 0,
      savedAt: Date.now(),
    };
    await setStorageKey("globalMarks", updated);
    return { ok: true, message: `Set global mark '${key}'` };
  },

  async "mark-get"(message) {
    const key = typeof message.key === "string" ? message.key : "";
    const marks = await getStorageKey("globalMarks", {});
    const mark = marks && typeof marks === "object" ? marks[key] : null;
    if (!mark?.url) {
      return { ok: false, message: `Global mark '${key}' not set` };
    }
    return { ok: true, mark };
  },

  async "mark-remove"(message) {
    const key = typeof message.key === "string" ? message.key : "";
    const marks = await getStorageKey("globalMarks", {});
    if (!marks || typeof marks !== "object" || !(key in marks)) {
      return { ok: false, message: "Mark not found" };
    }
    const updated = { ...marks };
    delete updated[key];
    await setStorageKey("globalMarks", updated);
    return { ok: true, message: `Removed global mark '${key}'` };
  },
};

ext.runtime.onMessage.addListener((message, sender) => {
  if (!message || typeof message.type !== "string") {
    return undefined;
  }
  const handler = HANDLERS[message.type];
  if (!handler) {
    return Promise.resolve({ ok: false, error: `Unknown message: ${message.type}` });
  }
  return handler(message, sender).catch((error) => ({
    ok: false,
    error: String(error),
    message: error?.message || String(error),
  }));
});
