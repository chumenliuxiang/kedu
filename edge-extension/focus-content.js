(() => {
  let panel;
  let expiry;
  let restoreFocus;

  function clear() {
    clearTimeout(expiry);
    if (!panel) return;
    if (panel.dialog.open) panel.dialog.close();
    panel.host.remove();
    panel = undefined;
    // Restoring focus does not move the cursor or scroll the original document.
    if (restoreFocus?.isConnected && document.visibilityState === "visible") {
      restoreFocus.focus?.({ preventScroll: true });
    }
    restoreFocus = undefined;
  }

  function installPanel() {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :host { all: initial !important; display: block !important; position: fixed !important;
        z-index: 2147483647 !important; inset: 0 !important; pointer-events: none !important; }
      .grace { position: fixed; right: 16px; top: 16px; max-width: calc(100vw - 32px);
        box-sizing: border-box; padding: 9px 13px; border-radius: 8px;
        background: #243830; color: #fff; font: 13px/1.4 system-ui, sans-serif;
        box-shadow: 0 2px 10px #0003; }
      [hidden] { display: none !important; }
      dialog { position: fixed; inset: 0; box-sizing: border-box; margin: 0; padding: 32px;
        border: 0; width: 100%; max-width: none; height: 100%; max-height: none;
        overflow: auto; background: #f5f8f6; color: #23362d; pointer-events: auto;
        font: 16px/1.55 system-ui, sans-serif; }
      dialog[open] { display: grid; place-items: center; }
      dialog:modal { overscroll-behavior: contain; }
      dialog::backdrop { background: #f5f8f6; overflow: hidden; overscroll-behavior: contain; }
      section { width: min(100%, 420px); }
      h1 { font-size: clamp(22px, 4vw, 32px); margin: 0 0 10px; }
      p { margin: 10px 0 0; color: #4a6156; }
      .task { overflow-wrap: anywhere; font-weight: 600; }
      @media (prefers-color-scheme: dark) {
        dialog, dialog::backdrop { background: #14211b; color: #e1eee6; }
        p { color: #baccc0; }
      }
    `);
    shadow.adoptedStyleSheets = [sheet];
    const grace = document.createElement("div");
    grace.className = "grace";
    grace.hidden = true;
    grace.setAttribute("role", "status");
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-labelledby", "kedu-focus-title");
    dialog.setAttribute("closedby", "none");
    dialog.addEventListener("cancel", event => event.preventDefault());
    const section = document.createElement("section");
    const title = document.createElement("h1");
    title.id = "kedu-focus-title";
    title.textContent = "当前网页不在专注白名单中";
    const task = document.createElement("p");
    task.className = "task";
    const hint = document.createElement("p");
    hint.textContent = "切换到允许的标签页，或点工具栏的刻度图标添加白名单。";
    section.append(title, task, hint);
    dialog.append(section);
    shadow.append(grace, dialog);
    document.documentElement.append(host);
    return { host, grace, dialog, task };
  }

  function apply(policy) {
    if (policy.url !== location.href || document.visibilityState !== "visible") return { applied: false };
    if (policy.state === "unknown") return { applied: Boolean(panel?.dialog.open) };
    if (policy.state !== "blocked" && policy.state !== "grace") { clear(); return { applied: false }; }

    if (!panel?.host.isConnected) { clear(); panel = installPanel(); }
    clearTimeout(expiry);
    // Superseded or disconnected policy cannot leave a page permanently inert.
    // The desktop handles a lost lease while focus remains active.
    expiry = setTimeout(clear, 4200);
    if (policy.state === "grace") {
      if (panel.dialog.open) panel.dialog.close();
      panel.grace.hidden = false;
      const seconds = Math.max(1, Math.ceil((policy.remainingMs || 0) / 1000));
      const label = `${seconds} 秒后限制此网页`;
      if (panel.grace.textContent !== label) panel.grace.textContent = label;
      return { applied: false };
    }
    panel.grace.hidden = true;
    const task = policy.task ? `专注任务：${policy.task}` : "";
    if (panel.task.textContent !== task) panel.task.textContent = task;
    if (!panel.dialog.open) {
      restoreFocus = document.activeElement;
      panel.dialog.showModal();
    }
    return { applied: true };
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== "kedu:focus-policy") return false;
    try { reply(apply(message)); }
    catch { clear(); reply({ applied: false }); }
    return false;
  });
  window.addEventListener("pagehide", clear);
})();
