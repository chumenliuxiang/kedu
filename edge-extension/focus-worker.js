// Focus policy requests never write to the recording stream. Only the desktop
// owns the grace deadline; the worker observes the foreground tab again at expiry.
globalThis.KeduFocus = (() => {
  const endpoint = `${LOOPBACK_ORIGIN}/v4/focus`;
  const stateKey = "keduFocusSession";
  const blockedPage = chrome.runtime.getURL("focus-blocked.html");
  const popupPage = chrome.runtime.getURL("popup.html");
  const pollMs = 750;
  let revision = 0;
  let queued = false;
  let heartbeatQueued = false;
  let running = null;
  let timer = null;

  async function request(name, body) {
    const response = await fetch(`${endpoint}/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(1200),
    });
    if (response.status === 404) throw new Error("请更新桌面刻度以使用网页白名单。");
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "刻度暂时无法处理请求。");
    return result;
  }

  async function foregroundTab() {
    const window = await chrome.windows.getLastFocused();
    if (!window.focused || !["normal", "popup", "app"].includes(window.type)) return null;
    const [tab] = await chrome.tabs.query({ active: true, windowId: window.id });
    return tab && Number.isInteger(tab.id) ? tab : null;
  }

  function samePage(left, right) {
    return Boolean(left && right && left.id === right.id && left.windowId === right.windowId &&
      left.url === right.url && (!right.pendingUrl || right.pendingUrl === left.url));
  }

  function fallbackKey(tabId) { return `keduFocusFallback:${tabId}`; }

  async function fallbackFor(tab) {
    if (tab.url !== blockedPage) return null;
    const key = fallbackKey(tab.id);
    return (await chrome.storage.session.get(key))[key] ?? null;
  }

  // Chromium's PDF viewer can expose a wrapped HTTP(S) or local file address.
  // Only these schemes can be restored through the extension's fallback page.
  function restorableUrl(raw) {
    try {
      let url = new URL(raw);
      const viewer = (["edge:", "chrome:"].includes(url.protocol) && url.hostname === "pdf") ||
        (url.protocol === "chrome-extension:" && url.hostname === "mhjfbmdgcfjbbpaeojofohoefgiehjai");
      if (viewer) url = new URL(url.searchParams.get("src") || url.searchParams.get("file") || "");
      if (!["http:", "https:", "file:"].includes(url.protocol) || url.username || url.password) return null;
      return url.href;
    } catch { return null; }
  }

  async function contentPolicy(tab, policy) {
    try {
      return await chrome.tabs.sendMessage(tab.id, {
        type: "kedu:focus-policy", url: tab.url, state: policy.state,
        remainingMs: policy.remainingMs, task: policy.task,
      }, { frameId: 0 });
    } catch { return null; }
  }

  async function restorePage(tab, fallback, generation) {
    if (!samePage(tab, await foregroundTab()) || generation !== revision) return;
    // replace() keeps the fallback page out of the browser's Back history.
    try {
      const result = await chrome.runtime.sendMessage({
        type: "kedu:focus-reveal", tabId: tab.id, url: fallback.restoreUrl,
      });
      if (result?.restored) return;
    } catch { /* The placeholder may still be loading. Recheck before retrying. */ }
    if (samePage(tab, await foregroundTab()) && generation === revision) await chrome.tabs.update(tab.id, { url: fallback.restoreUrl });
  }

  async function showFallback(tab, generation, task) {
    const restoreUrl = restorableUrl(tab.url);
    if (!restoreUrl || tab.url.length > 8192 || generation !== revision) return;
    const key = fallbackKey(tab.id);
    await chrome.storage.session.set({ [key]: { url: tab.url, restoreUrl, task } });
    if (samePage(tab, await foregroundTab()) && generation === revision) {
      await chrome.tabs.update(tab.id, { url: blockedPage });
    } else {
      await chrome.storage.session.remove(key);
    }
  }

  async function check(generation, heartbeat) {
    const tab = await foregroundTab();
    const observedAt = Date.now();
    const stored = (await chrome.storage.session.get(stateKey))[stateKey] ?? {
      clientId: crypto.randomUUID(), sequence: 0, wasFocused: false,
    };
    if (!tab && !stored.wasFocused && !heartbeat) return null;
    const fallback = tab && await fallbackFor(tab);
    // No information inferred from a tab in a different window or from an
    // uncommitted navigation. Unknown foreground belongs to the desktop fallback.
    const url = tab?.url && tab.url.length <= 8192 ? tab.url : "";
    const overlayApplied = tab && stored.overlay?.tabId === tab.id && stored.overlay.url === url;
    const { clientId, sequence } = stored;
    const next = { clientId, sequence: sequence + 1, wasFocused: Boolean(tab), overlay: overlayApplied ? stored.overlay : null };
    await chrome.storage.session.set({ [stateKey]: next });
    if (generation !== revision) return tab ? pollMs : null;
    let policy;
    try {
      policy = await request("observe", {
        clientId, sequence: next.sequence, observedAt, focused: Boolean(tab),
        windowId: tab?.windowId, tabId: tab?.id, title: tab?.title?.slice(0, 4096), url,
        blockedUrl: fallback?.url, overlayApplied: Boolean(overlayApplied),
      });
    } catch { return tab ? 1500 : null; }
    if (!tab) return null;
    if (generation !== revision || !samePage(tab, await foregroundTab())) return pollMs;

    if (fallback) {
      if (["allowed", "inactive"].includes(policy.state)) await restorePage(tab, fallback, generation);
    } else if (tab.url !== blockedPage) {
      const effect = await contentPolicy(tab, policy);
      if (generation !== revision) return pollMs;
      if (policy.state === "blocked" && !effect?.applied) await showFallback(tab, generation, policy.task);
      const overlay = policy.state === "blocked" && effect?.applied ? { tabId: tab.id, url } : null;
      if (overlay || next.overlay) await chrome.storage.session.set({ [stateKey]: { ...next, overlay } });
      if (overlay && !overlayApplied) return 35;
    }
    const untilDeadline = policy.state === "grace" && Number.isFinite(policy.remainingMs) ? policy.remainingMs : pollMs;
    return Math.max(35, Math.min(pollMs, untilDeadline));
  }

  async function drain() {
    let next = null;
    try {
      while (queued) {
        queued = false;
        const heartbeat = heartbeatQueued;
        heartbeatQueued = false;
        next = await check(revision, heartbeat);
      }
    } catch { next = 1500; }
    finally {
      running = null;
      if (queued) void wake();
      // This timer only refreshes foreground facts. The deadline lives on the
      // desktop and the existing alarm/events restart a suspended worker.
      else if (next !== null) timer = setTimeout(() => void wake(), next);
    }
  }

  function wake(heartbeat = false) {
    revision += 1;
    queued = true;
    heartbeatQueued ||= heartbeat;
    clearTimeout(timer);
    if (!running) running = drain();
    return running;
  }

  async function popupTarget() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !Number.isInteger(tab.id)) return null;
    const fallback = await fallbackFor(tab);
    const url = restorableUrl(fallback?.url ?? tab.url);
    if (!url || !/^https?:/.test(url)) return null;
    return { tabId: tab.id, url };
  }

  function scopeAddress(current, kind, path) {
    if (kind === "website" || kind === "website-page") return current.url;
    if (kind !== "website-path" || typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) {
      throw new Error("请输入以 / 开头的网址路径。");
    }
    const currentUrl = new URL(current.url);
    const prefix = new URL(path, currentUrl.origin);
    if (prefix.origin !== currentUrl.origin) throw new Error("路径必须属于当前网站。");
    return prefix.origin + prefix.pathname;
  }

  async function popupRequest(message) {
    const current = await popupTarget();
    if (message.type === "kedu:focus-current") return { page: current };
    if (!current || message.tabId !== current.tabId || message.url !== current.url) {
      throw new Error("当前网页已切换，请重新打开刻度扩展。");
    }
    const target = scopeAddress(current, message.kind, message.path);
    const route = message.type === "kedu:focus-add" ? "add" : "preview";
    const result = await request(route, { kind: message.kind, target });
    if (route === "add") void wake();
    return result;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (sender.url === popupPage && ["kedu:focus-current", "kedu:focus-preview", "kedu:focus-add"].includes(message?.type)) {
      void (async () => {
        try { sendResponse(await popupRequest(message)); }
        catch (error) { sendResponse({ error: error?.message || "刻度暂时无法处理请求。" }); }
      })();
      return true;
    }
    if (sender.url === blockedPage && sender.frameId === 0 && sender.tab && message?.type === "kedu:focus-fallback") {
      void (async () => {
        try { sendResponse({ task: (await fallbackFor(sender.tab))?.task }); }
        catch { sendResponse({}); }
        void wake();
      })();
      return true;
    }
    return false;
  });

  chrome.tabs.onRemoved.addListener(tabId => { void forget(tabId); });
  async function forget(tabId) {
    try { await chrome.storage.session.remove(fallbackKey(tabId)); } catch { /* Browser closing. */ }
  }
  chrome.webNavigation.onCommitted.addListener(details => {
    if (details.frameId === 0 && details.url !== blockedPage) void forget(details.tabId);
  });

  return { wake };
})();
