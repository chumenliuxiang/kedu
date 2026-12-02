const status = document.getElementById("status");
const refresh = document.getElementById("refresh");
const time = value => value ? new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(value)) : "暂无";

async function update() {
  refresh.disabled = true;
  let result;
  try { result = await chrome.runtime.sendMessage({ type: "kedu:status" }); }
  catch { result = null; }
  const online = Boolean(result?.bridgeOnline);
  document.getElementById("connection").textContent = online ? "已连接" : "未连接";
  document.getElementById("received").textContent = time(result?.lastReceivedAt);
  document.getElementById("written").textContent = time(result?.lastWrittenAt);
  status.className = result?.state === "recording" ? "recording" : "waiting";
  const labels = { recording: "正在记录前台网页", idle: "闲置中", inactive: "浏览器未在前台", unsupported_page: "当前页面不记录", stale: "网页采集已中断" };
  status.textContent = !online ? "刻度未连接" : !result.extensionOnline ? "尚未收到网页记录" : labels[result.state] || "等待确认当前网页";
  document.getElementById("message").textContent = !online ? "请先打开刻度，再刷新。" : result.message || "打开普通网页后检查最近收到与写入时间。";
  refresh.disabled = false;
}
refresh.addEventListener("click", update);
void update();

const form = document.getElementById("whitelist");
const scope = document.getElementById("whitelist-scope");
const prefix = document.getElementById("whitelist-prefix");
const path = document.getElementById("whitelist-path");
const preview = document.getElementById("whitelist-preview");
const feedback = document.getElementById("whitelist-feedback");
const save = document.getElementById("whitelist-save");
let currentPage;
let ready;
let revision = 0;
let previewTimer;

async function send(type, fields = {}) {
  const result = await chrome.runtime.sendMessage({ type, ...fields });
  if (!result) throw new Error("刻度扩展暂时无法连接。");
  if (result.error) throw new Error(result.error);
  return result;
}

function previewSelection() {
  prefix.hidden = scope.value !== "website-path";
  save.disabled = true;
  ready = undefined;
  preview.textContent = "";
  feedback.textContent = "";
  clearTimeout(previewTimer);
  const generation = ++revision;
  previewTimer = setTimeout(async () => {
    const selection = { ...currentPage, kind: scope.value, path: path.value.trim() };
    try {
      const result = await send("kedu:focus-preview", selection);
      if (generation !== revision) return;
      preview.textContent = result.target;
      if (selection.kind === "website") feedback.textContent = "允许该域名及其子域。";
      if (selection.kind === "website-path") feedback.textContent = "允许此路径及其下的页面。";
      ready = selection;
      save.disabled = false;
    } catch (error) {
      if (generation === revision) feedback.textContent = error.message;
    }
  }, 120);
}

async function loadPage() {
  try {
    const result = await send("kedu:focus-current");
    if (!result.page) { feedback.textContent = "打开普通网页后即可加入白名单。"; return; }
    currentPage = result.page;
    const pathname = new URL(currentPage.url).pathname;
    path.value = pathname.slice(0, pathname.lastIndexOf("/") + 1) || "/";
    scope.disabled = false;
    previewSelection();
  } catch (error) { feedback.textContent = error.message; }
}

scope.addEventListener("change", previewSelection);
path.addEventListener("input", previewSelection);
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (!ready || save.disabled) return;
  save.disabled = scope.disabled = path.disabled = true;
  try {
    const result = await send("kedu:focus-add", ready);
    preview.textContent = result.target;
    const seconds = Math.ceil((result.availableAt - Date.now()) / 1000);
    feedback.textContent = seconds > 0 ? `已加入白名单，约 ${seconds} 秒后生效。` : "已加入白名单。";
  } catch (error) {
    feedback.textContent = error.message;
    save.disabled = false;
  } finally {
    scope.disabled = path.disabled = false;
  }
});
void loadPage();
