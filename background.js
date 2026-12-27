"use strict";

const ext = globalThis.browser ?? globalThis.chrome;

ext.runtime.onMessage.addListener((message, sender) => {
  if (!message || typeof message.type !== "string") {
    return undefined;
  }

  switch (message.type) {
    case "reload": {
      const tabId = sender?.tab?.id;
      if (tabId == null) {
        return Promise.resolve({ ok: false, error: "No sender tab" });
      }
      return ext.tabs
        .reload(tabId, { bypassCache: Boolean(message.bypassCache) })
        .then(() => ({ ok: true }))
        .catch((error) => ({ ok: false, error: String(error) }));
    }

    case "open-tab": {
      const url = typeof message.url === "string" ? message.url : "";
      if (!url) {
        return Promise.resolve({ ok: false, error: "Missing URL" });
      }
      const createProps = {
        url,
        active: Boolean(message.active),
      };
      if (sender?.tab) {
        if (typeof sender.tab.windowId === "number") {
          createProps.windowId = sender.tab.windowId;
        }
        if (typeof sender.tab.index === "number") {
          createProps.index = sender.tab.index + 1;
        }
        if (typeof sender.tab.id === "number") {
          createProps.openerTabId = sender.tab.id;
        }
      }
      return ext.tabs
        .create(createProps)
        .then((tab) => ({ ok: true, tabId: tab?.id }))
        .catch((error) => ({ ok: false, error: String(error) }));
    }

    default:
      return Promise.resolve({ ok: false, error: `Unknown message: ${message.type}` });
  }
});
