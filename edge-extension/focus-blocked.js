chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== "kedu:focus-reveal") return false;
  void (async () => {
    try {
      const tab = await chrome.tabs.getCurrent();
      const url = new URL(message.url);
      if (tab?.id !== message.tabId || !["http:", "https:", "file:"].includes(url.protocol) || url.username || url.password) {
        reply({ restored: false });
        return;
      }
      const window = await chrome.windows.get(tab.windowId, { populate: true });
      const active = window.tabs?.find(tab => tab.active);
      if (!window.focused || active?.id !== tab.id || active.url !== location.href || active.pendingUrl) {
        reply({ restored: false });
        return;
      }
      reply({ restored: true });
      location.replace(url.href);
    } catch { reply({ restored: false }); }
  })();
  return true;
});

void (async () => {
  try {
    const result = await chrome.runtime.sendMessage({ type: "kedu:focus-fallback" });
    if (result?.task) {
      const task = document.getElementById("task");
      task.textContent = `专注任务：${result.task}`;
      task.hidden = false;
    }
  } catch { /* An updated extension may need a refresh of this old tab. */ }
})();
