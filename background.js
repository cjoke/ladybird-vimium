"use strict";

const ext = globalThis.browser ?? globalThis.chrome;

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

const HANDLERS = {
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
