import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import * as api from "./api";
import type { FocusAppearance, FocusState, FocusTask, FocusWhitelistInput, FocusWorkspaceData, ScheduleImport, ScheduleImportItem, ScheduleItem, TargetCatalog, WebsiteWhitelistKind } from "./types";
import { ApplicationIcon, useApplicationIcons } from "./components/ApplicationIcon";
import { TargetPicker } from "./components/TargetPicker";
import { useVisibleClock } from "./hooks/useVisibleClock";
import { usePolledQuery } from "./hooks/usePolledQuery";
import { FocusStatistics } from "./FocusStatistics";
import { FocusTodos, FocusTodoEditor } from "./components/FocusTodos";
import { FocusDial, ClockDigits } from "./components/FocusDial";
import { FocusPreferencesSettings } from "./components/FocusPreferencesSettings";
import { ThemeButton, WorkspaceHeader } from "./components/WorkspaceHeader";
import { useTodoPreferences } from "./focusTodos";
import { soundLabels, type AmbientControl } from "./hooks/useAmbience";
import { queryFocusStatistics } from "./focusStatisticsApi";
import { compactDuration } from "./format";
import { focusDisplay, secondsText } from "./focusClock";
import { scheduleDayMinute, scheduleEnd, scheduleMinute, scheduleStatus } from "./scheduleTime";
import { createScheduleExample, ScheduleImportGuide } from "./ScheduleImportGuide";
import { dateKey, shiftDate } from "./statisticsDates";
import { Icon } from "./components/Icon";
import { Segmented } from "./components/ui";
import "./FocusWorkspace.css";

export const emptyFocusWorkspace = (): FocusWorkspaceData => ({ tasks: [], session: null, whitelist: [], appearance: { style: "normal", size: "normal", autoImmerse: false }, preferences: { ...api.defaultFocusPreferences } });

function Modal({ title, close, children, wide = false, closeBeforeRestore = false, busy = false }: { title: string; close: () => void; children: React.ReactNode; wide?: boolean; closeBeforeRestore?: boolean; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const before = document.activeElement; const dialog = ref.current; dialog?.showModal(); return () => { if (closeBeforeRestore && dialog?.open) dialog.close(); if (before instanceof HTMLElement && before.isConnected) before.focus(); }; }, []);
  return <dialog ref={ref} className={`modal fw-modal ${wide ? "fw-modal-wide" : ""}`} onCancel={event => { event.preventDefault(); if (!busy) close(); }} aria-label={title}>
    <header><h2>{title}</h2><button type="button" className="icon-button" aria-label="关闭" disabled={busy} onClick={close}>×</button></header>{children}
  </dialog>;
}

function Tabs<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; label: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return <div className="fw-tabs" role="tablist" aria-label={label}>{options.map((item, index) => <button ref={node => { refs.current[index] = node; }} key={item.value} type="button" role="tab" aria-selected={value === item.value} tabIndex={value === item.value ? 0 : -1} onClick={() => onChange(item.value)} onKeyDown={event => { if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return; event.preventDefault(); const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + options.length) % options.length; onChange(options[next].value); refs.current[next]?.focus(); }}>{item.label}</button>)}</div>;
}

const websiteScopes: { value: WebsiteWhitelistKind; label: string; placeholder: string; description: string }[] = [
  { value: "website-page", label: "指定页面", placeholder: "https://example.com/course/lesson-1", description: "仅放行指定页面。" },
  { value: "website-path", label: "网址路径", placeholder: "https://example.com/course/", description: "放行该网址路径及其下的页面。" },
  { value: "website", label: "整个网站", placeholder: "example.com", description: "放行整个网站及其子域名。" },
];

function Whitelist({ workspace, catalog, close, changed }: { workspace: FocusWorkspaceData; catalog: TargetCatalog; close: () => void; changed: () => Promise<void> }) {
  const [tab, setTab] = useState<"application" | "website">("application");
  const [selected, setSelected] = useState<FocusWhitelistInput | null>(null);
  const [scope, setScope] = useState<WebsiteWhitelistKind>("website-page");
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const now = useVisibleClock();
  const applications = workspace.whitelist.filter(item => item.targetKind === "application");
  const websites = workspace.whitelist.filter(item => item.targetKind !== "application");
  const selectedScope = websiteScopes.find(item => item.value === scope);
  const icons = useApplicationIcons(applications.map(item => item.path || item.target));
  const act = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); await changed(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  return <Modal title="全局白名单" close={close} wide closeBeforeRestore>
    <Tabs value={tab} options={[{ value: "application", label: "应用" }, { value: "website", label: "网页" }]} label="白名单类型" onChange={value => { setTab(value); setError(""); }}/>
    {tab === "application" ? <div role="tabpanel" aria-label="应用白名单">
      <div className="fw-whitelist-add">
        <TargetPicker kind="application" value={selected?.target ?? ""} catalog={catalog} onChange={(target, displayName, path) => setSelected({ targetKind: "application", target, displayName, path: path ?? catalog.applications.find(app => app.executableName.toLowerCase() === target.toLowerCase())?.path })}/>
        <button className="primary" disabled={!selected || busy} onClick={() => void act(async () => { if (selected) await api.saveFocusWhitelist(selected); setSelected(null); })}>添加</button>
      </div>
      <ul className="fw-whitelist-grid">{applications.map(item => <li key={item.id}><button className="fw-launch-app" type="button" disabled={busy || item.availableAt > now} onClick={() => void act(() => api.launchFocusApplication(item.id))}><ApplicationIcon name={item.displayName} target={item.path || item.target} icons={icons}/><b>{item.displayName}</b>{item.availableAt > now && <small>等待生效</small>}</button><button type="button" className="fw-remove" aria-label={`移除 ${item.displayName}`} disabled={busy} onClick={() => void act(() => api.removeFocusWhitelist(item.id))}>×</button></li>)}</ul>
      {!applications.length && <div className="fw-empty">尚未添加应用</div>}
    </div> : <div role="tabpanel" aria-label="网页白名单">
      <form className="fw-website-add" aria-label="添加网页白名单" onSubmit={event => {
        event.preventDefault();
        if (!address.trim()) return;
        void act(async () => {
          await api.saveFocusWhitelist({ targetKind: scope, target: address.trim(), displayName: address.trim() });
          setAddress("");
        });
      }}>
        <label>放行范围<select value={scope} disabled={busy} onChange={event => { setScope(event.target.value as WebsiteWhitelistKind); setError(""); }}>{websiteScopes.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <label>网址<input type="text" inputMode="url" autoComplete="off" spellCheck={false} aria-describedby="fw-website-note" maxLength={4096} required disabled={busy} value={address} placeholder={selectedScope?.placeholder} onChange={event => { setAddress(event.target.value); setError(""); }}/></label>
        <button className="primary" disabled={!address.trim() || busy}>添加</button>
      </form>
      <p className="fw-field-note" id="fw-website-note">{selectedScope?.description}也可通过 Edge 工具栏的刻度图标添加。</p>
      {websites.length ? <ul className="fw-website-list">{websites.map(item => <li key={item.id}>
        <div><code>{item.target}</code><small>{websiteScopes.find(scope => scope.value === item.targetKind)?.label}{item.availableAt > now && ` · ${Math.ceil((item.availableAt - now) / 1000)} 秒后生效`}</small></div>
        <button type="button" className="secondary" aria-label={`移除 ${item.target}`} disabled={busy} onClick={() => void act(() => api.removeFocusWhitelist(item.id))}>移除</button>
      </li>)}</ul> : <div className="fw-empty">尚未添加网页</div>}
    </div>}
    {error && <p className="fw-error" role="alert">{error}</p>}
    <footer><button type="button" className="secondary" onClick={close}>完成</button></footer>
  </Modal>;
}

function AppearanceEditor({ appearance, save, close }: { appearance: FocusAppearance; save: (value: FocusAppearance) => Promise<void>; close: () => void }) {
  const [value, setValue] = useState(appearance); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  return <Modal title="计时器外观" close={close}><form onSubmit={async event => { event.preventDefault(); setBusy(true); try { await save(value); close(); } catch (reason) { setError(String(reason)); } finally { setBusy(false); } }}><fieldset><legend>数字样式</legend><div className="fw-style-options">{(["normal", "digital", "flip"] as const).map(style => <button key={style} type="button" aria-pressed={value.style === style} onClick={() => setValue(current => ({ ...current, style }))}><ClockDigits value="25:00" style={style}/><span>{style === "normal" ? "普通" : style === "digital" ? "电子时钟" : "翻页时钟"}</span></button>)}</div></fieldset><label>数字大小<select value={value.size} onChange={event => setValue(current => ({ ...current, size: event.target.value as FocusAppearance["size"] }))}><option value="small">小</option><option value="normal">普通</option><option value="large">大</option></select></label><label className="fw-check"><input type="checkbox" checked={value.autoImmerse} onChange={event => setValue(current => ({ ...current, autoImmerse: event.target.checked }))}/>屏幕自动沉浸</label><p className="fw-field-note">计时页前台 3 秒无操作后，只显示黑底翻页时钟。</p>{error && <p role="alert" className="fw-error">{error}</p>}<footer><button type="button" className="secondary" onClick={close}>取消</button><button className="primary" disabled={busy}>保存外观</button></footer></form></Modal>;
}

function ScheduleEditor({ item, date, tasks, close, save }: { item: ScheduleItem | null; date: string; tasks: FocusTask[]; close: () => void; save: (date: string, item: ScheduleImportItem) => Promise<void> }) {
  const [taskId, setTaskId] = useState(item?.taskId ?? 0);
  const [name, setName] = useState(item?.label ?? "学习");
  const [minutes, setMinutes] = useState(item?.durationMinutes ?? 25);
  const [mode, setMode] = useState(item?.mode ?? "normal");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const linkedTaskMissing = taskId !== 0 && !tasks.some(task => task.id === taskId);

  return <Modal title={item ? "编辑专注时段" : "添加专注时段"} close={close} busy={busy}>
    <form onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      const form = new FormData(event.currentTarget);
      setBusy(true);
      setError("");
      try {
        await save(String(form.get("date")), { label: name.trim(), taskId: taskId || null, start: String(form.get("start")), durationMinutes: minutes, mode });
        close();
      } catch (reason) { setError(String(reason)); }
      finally { setBusy(false); }
    }}>
      <fieldset className="fw-schedule-fields" disabled={busy}>
        <label>执行日期<input type="date" name="date" defaultValue={item?.date ?? date} required/></label>
        <label>关联任务<select aria-label="关联任务" value={taskId} onChange={event => {
          const id = Number(event.target.value);
          setTaskId(id);
          const task = tasks.find(entry => entry.id === id);
          if (task) { setName(task.name); setMinutes(task.durationMinutes); setMode(task.mode); }
        }}>
          <option value={0}>不关联任务</option>
          {linkedTaskMissing && <option value={taskId} disabled>已删除任务，请重新选择</option>}
          {tasks.map(task => <option key={task.id} value={task.id}>{task.name}</option>)}
        </select></label>
        <label>时段名称<input value={name} onChange={event => setName(event.target.value)} required/></label>
        <div className="field-row">
          <label>开始时间<input name="start" type="time" defaultValue={item?.start ?? "09:00"} required/></label>
          <label>时长（分钟）<input type="number" min="1" max="720" value={minutes} onChange={event => setMinutes(Number(event.target.value))} required/></label>
        </div>
        <label>模式<select value={mode} onChange={event => setMode(event.target.value as ScheduleImportItem["mode"])}><option value="normal">普通</option><option value="strict">严格</option></select></label>
      </fieldset>
      {error && <p role="alert" className="fw-error">{error}</p>}
      <footer><button className="secondary" type="button" disabled={busy} onClick={close}>取消</button><button className="primary" disabled={busy || linkedTaskMissing || !name.trim()}>保存时段</button></footer>
    </form>
  </Modal>;
}

function ImportTaskOptions({ tasks, link }: { tasks: FocusTask[]; link: string }) {
  return <><option value="none">不关联任务</option><option value="new">创建同名任务</option>{!( ["none", "new"].includes(link) || tasks.some(task => String(task.id) === link)) && <option value={link}>任务编号 {link} 不存在，请重新选择</option>}{tasks.map(task => <option key={task.id} value={task.id}>{task.name}</option>)}</>;
}

function importTaskDescription(link: string, tasks: FocusTask[]): string {
  if (link === "none") return "不关联任务";
  if (link === "new") return "创建同名任务";
  const task = tasks.find(entry => String(entry.id) === link);
  return task ? `关联任务：${task.name}` : `任务编号 ${link} 不存在，请在编辑中重新选择`;
}

function ImportItemEditor({ item, link, tasks, close, save }: { item: ScheduleImportItem; link: string; tasks: FocusTask[]; close: () => void; save: (item: ScheduleImportItem, link: string) => void }) {
  const [value, setValue] = useState(item); const [selectedLink, setSelectedLink] = useState(link); const [error, setError] = useState("");
  return <Modal title="编辑导入时段" close={close} closeBeforeRestore><form onSubmit={event => {
    event.preventDefault();
    if (!value.label.trim()) { setError("时段名称不能为空"); return; }
    if (selectedLink === "new" && [...value.label.trim()].length > 100) { setError("任务名称不能超过 100 个字"); return; }
    if (!Number.isInteger(value.durationMinutes) || value.durationMinutes < 1 || value.durationMinutes > 720) { setError("时长须为 1 到 720 分钟"); return; }
    save(value, selectedLink); close();
  }}>
    <label>时段名称<input autoFocus aria-label="时段名称" value={value.label} onChange={event => setValue({ ...value, label: event.target.value })} required/></label>
    <div className="field-row"><label>开始时间<input aria-label="开始时间" type="time" value={value.start} onChange={event => setValue({ ...value, start: event.target.value })} required/></label><label>时长（分钟）<input aria-label="时长（分钟）" type="number" min="1" max="720" step="1" value={value.durationMinutes} onChange={event => setValue({ ...value, durationMinutes: Number(event.target.value) })} required/></label></div>
    <label>模式<select value={value.mode} onChange={event => setValue({ ...value, mode: event.target.value as ScheduleImportItem["mode"] })}><option value="normal">普通</option><option value="strict">严格</option></select></label>
    <label>关联任务<select aria-label="关联任务" value={selectedLink} onChange={event => setSelectedLink(event.target.value)}><ImportTaskOptions tasks={tasks} link={selectedLink}/></select></label>
    {error && <p role="alert" className="fw-error">{error}</p>}<footer><button type="button" className="secondary" onClick={close}>取消</button><button className="primary">保存时段</button></footer>
  </form></Modal>;
}

function ScheduleImporter({ date, tasks, close, imported }: { date: string; tasks: FocusTask[]; close: () => void; imported: (date: string) => void }) {
  const [selectedDate, setDate] = useState(date);
  const [draft, setDraft] = useState(() => createScheduleExample(tasks));
  const [preview, setPreview] = useState<ScheduleImport | null>(null);
  const [links, setLinks] = useState<string[]>([]);
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const parse = () => {
    try {
      const value = JSON.parse(draft) as ScheduleImport;
      if (!value || typeof value.name !== "string" || !Array.isArray(value.items) || value.items.length < 1 || value.items.length > 48) throw new Error("需要日程名称和 1 到 48 个时段");
      if (value.items.some(item => !item || typeof item.label !== "string" || typeof item.start !== "string" || typeof item.durationMinutes !== "number" || !["normal", "strict"].includes(item.mode) || (item.taskId != null && (!Number.isSafeInteger(item.taskId) || item.taskId <= 0)))) throw new Error("请检查每个时段的名称、时间、时长、模式及任务编号格式");
      setPreview(value);
      setLinks(value.items.map(item => item.taskId == null ? "none" : String(item.taskId)));
      setError("");
    } catch (reason) { setPreview(null); setError(String(reason)); }
  };
  const validate = () => {
    if (!preview) return "请先预览日程";
    if (scheduleDayMinute(selectedDate) === null) return "请选择有效的执行日期";
    if (!preview.name.trim()) return "日程名称不能为空";
    if (!preview.items.length || preview.items.length > 48) return "日程需要 1 到 48 个时段";
    const ranges: { start: number; end: number }[] = [];
    for (const [index, item] of preview.items.entries()) {
      if (!item.label.trim()) return `第 ${index + 1} 个时段的名称不能为空`;
      if (links[index] === "new" && [...item.label.trim()].length > 100) return `第 ${index + 1} 个时段的任务名称不能超过 100 个字`;
      const start = scheduleMinute(item.start);
      if (start === null) return `第 ${index + 1} 个时段的开始时间无效`;
      if (!Number.isInteger(item.durationMinutes) || item.durationMinutes < 1 || item.durationMinutes > 720) return `第 ${index + 1} 个时段的时长须为 1 到 720 分钟`;
      if (!["normal", "strict"].includes(item.mode)) return `第 ${index + 1} 个时段的模式无效`;
      if (!["none", "new"].includes(links[index]) && !tasks.some(task => String(task.id) === links[index])) return `第 ${index + 1} 个时段关联的任务不存在，请重新选择`;
      ranges.push({ start, end: start + item.durationMinutes });
    }
    ranges.sort((a, b) => a.start - b.start);
    if (ranges.some((range, index) => index > 0 && range.start < ranges[index - 1].end)) return "日程时段不能互相重叠";
    return "";
  };
  return <><Modal title="导入日程" close={close} wide busy={busy}><form onSubmit={async event => {
    event.preventDefault(); if (!preview || busy) return;
    const validationError = validate(); if (validationError) { setError(validationError); return; }
    setBusy(true); setError("");
    try {
      const createTaskIndices = links.flatMap((link, index) => link === "new" ? [index] : []);
      const items = preview.items.map((item, index) => ({ ...item, taskId: links[index] === "none" || links[index] === "new" ? null : Number(links[index]) }));
      await api.importSchedule(selectedDate, { ...preview, items }, { createTaskIndices });
      imported(selectedDate);
      close();
    } catch (reason) { setError(String(reason)); } finally { setBusy(false); }
  }}>
    <fieldset className="fw-schedule-fields" disabled={busy}>
      <label>执行日期<input type="date" value={selectedDate} onChange={event => { setDate(event.target.value); setError(""); }} required/></label>
      <ScheduleImportGuide tasks={tasks} setDraft={value => { setDraft(value); setPreview(null); setError(""); }}/>
      <label>日程 JSON<textarea aria-label="日程 JSON" spellCheck={false} value={draft} onChange={event => { setDraft(event.target.value); setPreview(null); setError(""); }}/></label>
      <p className="fw-field-note">请先点击“预览”，检查或编辑时段后再导入。修改 JSON 后需要重新预览。</p>
      {error && <p role="alert" className="fw-error">{error}</p>}
      {preview && <div className="fw-import-preview">
        <label>日程名称<input value={preview.name} onChange={event => setPreview({ ...preview, name: event.target.value })}/></label>
        {preview.items.map((item, index) => <div className="fw-import-row" key={index}>
          <span><time>{item.start}</time><b>{item.label}</b><small>{item.durationMinutes} 分钟 · {item.mode === "strict" ? "严格" : "普通"} · {importTaskDescription(links[index], tasks)}</small></span>
          <button type="button" className="secondary" aria-label={`编辑时段 ${item.label}`} onClick={() => setEditingIndex(index)}>编辑</button>
          <button type="button" className="secondary" aria-label={`删除时段 ${item.label}`} onClick={() => { setPreview({ ...preview, items: preview.items.filter((_, i) => i !== index) }); setLinks(current => current.filter((_, i) => i !== index)); }}>删除</button>
        </div>)}
        {!preview.items.length && <p className="fw-field-note">没有可导入的时段，请重新预览 JSON。</p>}
      </div>}
      <p className="fw-field-note">将替换所选日期尚未开始的安排。</p>
    </fieldset>
    <footer><button type="button" className="secondary" disabled={busy} onClick={parse}>预览</button><button className="primary" disabled={!preview?.items.length || busy}>导入</button></footer>
  </form></Modal>{editingIndex !== null && preview && <ImportItemEditor item={preview.items[editingIndex]} link={links[editingIndex]} tasks={tasks} close={() => setEditingIndex(null)} save={(item, link) => { setPreview({ ...preview, items: preview.items.map((entry, i) => i === editingIndex ? item : entry) }); setLinks(current => current.map((entry, i) => i === editingIndex ? link : entry)); setError(""); }}/>}</>;
}

function ScheduleList({ date, setDate, tasks, session, viewTimer, changed }: {
  date: string;
  setDate: (date: string) => void;
  tasks: FocusTask[];
  session: FocusState | null;
  viewTimer: () => void;
  changed: () => Promise<void>;
}) {
  const [editor, setEditor] = useState<ScheduleItem | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const now = useVisibleClock();
  const today = dateKey(new Date(now));
  const validDate = scheduleDayMinute(date) !== null;
  // The session identity refreshes the list as soon as a slot starts or ends.
  const query = useCallback(async () => ({ date, revision, items: await api.listSchedule(date) }), [date, revision, session?.id, session?.status]);
  const { data, state, error: loadError } = usePolledQuery<Awaited<ReturnType<typeof query>> | null>(query, () => null, { enabled: validDate, intervalMs: 5000 });
  const current = data?.date === date ? data : null;
  const schedule = current?.items ?? [];
  const editable = schedule.filter(item => !item.started);
  const all = editable.length > 0 && editable.every(item => item.enabled);
  const busyRows = busy || state !== "ready" || current?.revision !== revision;

  function selectDate(next: string) {
    setError("");
    setDate(next);
  }

  function refreshAfterWrite(next = date) {
    selectDate(next);
    setRevision(value => value + 1);
    // A failed refresh must not make a successful import look as if it can be retried.
    void changed().catch(reason => setError(`日程已更新，专注状态刷新失败：${String(reason)}`));
  }

  async function run(action: () => Promise<unknown>) {
    if (busyRows) return;
    setBusy(true);
    setError("");
    try { await action(); refreshAfterWrite(); }
    catch (reason) { setError(String(reason)); setRevision(value => value + 1); }
    finally { setBusy(false); }
  }

  return <section className="fw-schedules">
    <header>
      <div className="fw-schedule-date">
        <button type="button" className="secondary" aria-label="前一天" title="前一天" disabled={!validDate || busy} onClick={() => selectDate(shiftDate(date, -1))}><Icon name="chevronLeft" size={14}/></button>
        <input type="date" aria-label="日程日期" value={date} disabled={busy} onChange={event => selectDate(event.target.value)}/>
        <button type="button" className="secondary" aria-label="后一天" title="后一天" disabled={!validDate || busy} onClick={() => selectDate(shiftDate(date, 1))}><Icon name="chevronRight" size={14}/></button>
        <button type="button" className="secondary" disabled={date === today || busy} onClick={() => selectDate(today)}>今天</button>
      </div>
      <div className="fw-schedule-actions">
        <button type="button" className="secondary" disabled={busyRows || !editable.length} onClick={() => void run(() => api.setScheduleDayEnabled(date, !all))}>{all ? "全部关闭" : "全部开启"}</button>
        <button type="button" className="secondary" disabled={!validDate || busy} onClick={() => setImporting(true)}>导入日程</button>
        <button type="button" className="primary" disabled={!validDate || busy} onClick={() => setEditor("new")}>添加时段</button>
      </div>
    </header>
    {(error || (validDate && loadError)) && <p role="alert" className="fw-error">{error || loadError}</p>}
    {!validDate ? <div className="fw-empty fw-empty-schedule"><p>请选择要查看的日期</p></div>
      : state === "error" ? <div className="fw-empty fw-empty-schedule"><button type="button" className="secondary" onClick={() => setRevision(value => value + 1)}>重新读取</button></div>
      : !current ? <div className="fw-empty fw-empty-schedule"><p role="status">正在读取安排…</p></div>
      : schedule.length ? <ul aria-busy={busyRows}>{schedule.map(item => {
        const status = scheduleStatus(item, session, now);
        const active = status === "进行中" || status === "暂停中";
        const waiting = status === "待开始" || status === "等待开始";
        return <li key={item.id} className={status === "已关闭" || status === "已错过" ? "fw-schedule-off" : ""}>
          <div className="fw-schedule-time"><time>{item.start}</time><small>至 {scheduleEnd(item)}</small></div>
          <div className="fw-schedule-copy"><h3>{item.label}</h3><p>{item.durationMinutes} 分钟 · {item.mode === "strict" ? "严格" : "普通"}{item.taskId ? ` · ${tasks.find(task => task.id === item.taskId)?.name ?? "已删除任务"}` : ""}</p></div>
          <span className={`fw-schedule-status ${active ? "is-active" : waiting ? "is-enabled" : ""}`}>{status}</span>
          <div className="fw-row-actions">
            {active ? <button type="button" onClick={viewTimer}>查看计时</button> : !item.started && <>
              <button type="button" disabled={busyRows} aria-label={`编辑时段 ${item.label}`} onClick={() => setEditor(item)}>编辑</button>
              <button type="button" disabled={busyRows} aria-label={`删除时段 ${item.label}`} onClick={() => { if (window.confirm("删除这个专注时段？")) void run(() => api.deleteScheduleItem(item.id)); }}>删除</button>
              <label className="switch"><input type="checkbox" aria-label={`${item.label}启用`} disabled={busyRows} checked={item.enabled} onChange={event => void run(() => api.setScheduleItemEnabled(item.id, event.target.checked))}/><i/></label>
            </>}
          </div>
        </li>;
      })}</ul> : <div className="fw-empty fw-empty-schedule"><p>这一天还没有安排</p><button type="button" className="secondary" onClick={() => setEditor("new")}>添加时段</button></div>}
    {editor && <ScheduleEditor item={editor === "new" ? null : editor} date={date} tasks={tasks} close={() => setEditor(null)} save={async (selectedDate, input) => {
      await api.saveScheduleItem(editor === "new" ? null : editor.id, selectedDate, input);
      refreshAfterWrite(selectedDate);
    }}/>}
    {importing && <ScheduleImporter date={date} tasks={tasks} close={() => setImporting(false)} imported={refreshAfterWrite}/>}
  </section>;
}

type FocusTab = "tasks" | "schedule" | "statistics";
type Popover = "tasks" | "audio" | "prefs" | "appearance" | "whitelist" | "finish" | null;

type FocusProps = {
  workspace: FocusWorkspaceData;
  catalog: TargetCatalog;
  changed: () => Promise<void>;
  timerRequest: number;
  modalOpen: boolean;
  onSuspend?: () => void;
  selectedId: number | null;
  onSelect: (id: number) => void;
  tab: FocusTab;
  onTab: (tab: FocusTab) => void;
  audio: AmbientControl;
  openTimer: () => void;
  openFocus: () => void;
  dayStartedAt: number;
  home?: boolean;
};

function DaySummary({ start, session, open }: {
  start: number; session: FocusState | null; open: () => void;
}) {
  const query = useCallback(async () => {
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return (await queryFocusStatistics({ start, end: end.getTime() })).range;
  }, [start, session?.id, session?.status]);
  const { data, error, reload } = usePolledQuery(query, () => null, { intervalMs: 30_000 });
  if (error) return <button type="button" className="fc-link" title={error} onClick={reload}>统计读取失败，点击重试</button>;
  return <button className="fc-total" type="button" onClick={open} title="查看专注统计">
    <span>今日专注<b>{data ? compactDuration(data.milliseconds) : "—"}</b></span>
    <span>完成轮数<b>{data ? data.completedCount + " 轮" : "—"}</b></span>
    <Icon name="chevronRight" size={18}/>
  </button>;
}

function SoundControl({ audio }: { audio: AmbientControl }) {
  return <div className="fc-audio">
    {(Object.keys(soundLabels) as Array<keyof typeof soundLabels>).map(id =>
      <button type="button" key={id} className="fc-option" aria-pressed={id === audio.sound}
        onClick={() => { audio.setError(""); audio.setSound(id); }}>
        <Icon name="audio"/>{soundLabels[id]}{audio.sound === id && <Icon name="check" size={16}/>}
      </button>
    )}
    <label>音量<input type="range" min={0} max={100} value={Math.round(audio.volume * 100)}
      onChange={event => audio.setVolume(Number(event.target.value) / 100)}/>{Math.round(audio.volume * 100)}%</label>
    <small>专注时播放，暂停和休息时静音。</small>
    {audio.error && <p className="fw-error" role="alert">{audio.error}</p>}
  </div>;
}

function useImmersion(enabled: boolean) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (!enabled) { setHidden(false); return; }
    let timeout: number | undefined;
    const wake = () => {
      window.clearTimeout(timeout);
      setHidden(false);
      if (!document.hidden && document.hasFocus()) timeout = window.setTimeout(() => setHidden(true), 3000);
    };
    const events = ["pointermove", "pointerdown", "keydown", "focus", "blur"];
    wake();
    events.forEach(name => window.addEventListener(name, wake));
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.clearTimeout(timeout);
      events.forEach(name => window.removeEventListener(name, wake));
      document.removeEventListener("visibilitychange", wake);
    };
  }, [enabled]);
  return enabled && hidden;
}

export function FocusWorkspace({ workspace, catalog, changed, timerRequest, modalOpen, onSuspend,
  selectedId, onSelect, tab, onTab, audio, home, openTimer, openFocus, dayStartedAt }: FocusProps) {
  const [timer, setTimer] = useState(!home && timerRequest > 0);
  const [preparing, setPreparing] = useState(false);
  const [editing, setEditing] = useState<FocusTask | "new" | null>(null);
  const [panel, setPanel] = useState<Popover>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [scheduleDate, setScheduleDate] = useState(() => dateKey(new Date()));
  const host = useRef<HTMLDivElement>(null);
  const { tasks, session, preferences, appearance } = workspace;
  const prefs = useTodoPreferences();
  const current = session?.status === "completed" && (!timer || preparing) ? null : session;
  const scene = timer;
  const selected = tasks.find(t => t.id === (current?.taskId ?? selectedId) && (current || !prefs.checked(t.id)))
    ?? tasks.find(t => !prefs.checked(t.id)) ?? null;
  const mode = current?.mode ?? selected?.mode ?? "normal";
  const quiet = useImmersion(scene && !!current && current.status !== "completed" && appearance.autoImmerse && !modalOpen && !panel && !editing && !error);
  const close = () => setPanel(null);
  useEffect(() => {
    if (session && session.status !== "completed") setPreparing(false);
    if (session?.status !== "focusing" && session?.status !== "away") setPanel(value => value === "finish" ? null : value);
  }, [session?.id, session?.status]);

  useEffect(() => { if (!home && timerRequest) setTimer(true); }, [timerRequest, home]);
  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  useEffect(() => () => {
    if (fullscreen && api.isDesktop()) void getCurrentWindow().setFullscreen(false).catch(() => {});
  }, [fullscreen]);

  const run = async (action: () => Promise<unknown>, after?: () => void) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); await changed(); after?.(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  const showTimer = () => { setPreparing(false); if (home) openTimer(); else setTimer(true); };
  const expand = () => {
    if (current) showTimer();
    else if (home) openFocus();
    else { setPreparing(true); setTimer(true); }
  };
  const launch = (task: FocusTask | null) => {
    if (current && current.status !== "completed") { showTimer(); return; }
    if (task) onSelect(task.id);
    void run(() => task ? api.startFocusTask(task.id) : api.startFocus("快速专注", 25, "normal"), showTimer);
  };
  const edit = (task: FocusTask | null) => { close(); setEditing(task ?? "new"); };
  const leaveTimer = async () => {
    try {
      if (fullscreen && api.isDesktop()) await getCurrentWindow().setFullscreen(false);
      else if (document.fullscreenElement) await document.exitFullscreen();
      setFullscreen(false); setTimer(false);
    } catch (reason) { setError(String(reason)); }
  };
  const toggleFullscreen = async () => {
    try {
      if (api.isDesktop()) {
        const win = getCurrentWindow();
        const next = !(await win.isFullscreen());
        await win.setFullscreen(next); setFullscreen(next);
      } else if (document.fullscreenElement) await document.exitFullscreen();
      else await host.current?.requestFullscreen();
    } catch (reason) { setError(`无法全屏：${String(reason)}`); }
  };
  const phase = current?.status ?? "ready";
  const active = current && (phase === "focusing" || phase === "away");
  const paused = phase === "away";
  const rest = phase === "resting";
  const complete = phase === "completed";
  const phaseTitle = paused ? "已暂停" : rest ? "休息中" : complete ? "专注完成" : "正在专注";
  const canPause = current && (paused || (current.mode === "normal" && current.leaveRemainingMilliseconds > 0));
  const soundButton = <button type="button" className="fc-link" onClick={() => setPanel("audio")}>
    <Icon name="audio" size={17}/>{audio.sound === "off" ? "背景音" : soundLabels[audio.sound]}
  </button>;
  const dial = <FocusDial session={current} task={selected} appearance={appearance} immersive={scene} quiet={quiet}
    onBoundary={() => void changed().catch(reason => setError(String(reason)))}
    edit={() => edit(selected)} choose={() => setPanel("tasks")}/>;
  const controls = <div className="fc-actions">
    {!current && <button type="button" className="primary" disabled={busy} onClick={() => launch(selected)}>
      <Icon name="play" size={16}/>开始专注</button>}
    {active && canPause && <button type="button" className="primary" disabled={busy}
      onClick={() => void run(() => paused ? api.resumeFocus(current.id) : api.pauseFocus(current.id))}>
      <Icon name={paused ? "play" : "pause"} strokeWidth={2.6} size={16}/>{paused ? "继续" : "暂停"}</button>}
    {active && <button type="button" className={canPause ? "fc-soft" : "primary"} disabled={busy}
      onClick={() => setPanel("finish")}>{current.timerKind === "countup" ? "完成" : "提前完成"}</button>}
    {rest && current && <button type="button" className="fc-soft" disabled={busy}
      onClick={() => void run(() => api.skipFocusBreak(current.id), showTimer)}>跳过休息</button>}
    {complete && current?.taskId && selected?.id === current.taskId &&
      <button className="primary" type="button" disabled={busy} onClick={() => launch(selected)}><Icon name="repeat" size={16}/>再来一轮</button>}
    {complete && <button className="fc-soft" type="button" onClick={() => void leaveTimer()}>返回{tab === "schedule" ? "日程" : "待办"}</button>}
  </div>;

  const waiting = current?.status === "focusing" && current.mode === "normal";
  const settingsButton = <button type="button" className="fc-tool" aria-label="计时设置" title="计时设置" onClick={() => setPanel("prefs")}><Icon name="settings" size={17}/></button>;
  const alert = (error || audio.error) && <button className="kd-toast" role="alert" onClick={() => { setError(""); audio.setError(""); }}>{error || audio.error}<Icon name="close"/></button>;
  const card = <section data-phase={phase} className={`kd-card fc-panel ${home ? "fc-quick" : "fc-deck"}`}>
    <header><h2><Icon name="focus" size={18}/>{current ? phaseTitle : home ? "快速专注" : "专注计时"}</h2>
      {!home && settingsButton}
      <button className="fc-tool" type="button" aria-label={home ? "打开专注页" : "展开计时"}
        title={home ? "打开专注页" : "展开计时"} onClick={expand}>
        <Icon name="expand" size={17}/>
      </button>
    </header>
    {dial}
    {!home && <div className="fc-mode">
      {soundButton}
      <button type="button" className="fc-link" onClick={() => current ? setPanel("prefs") : edit(selected)}>
        <Icon name="shield" size={16}/>{mode === "strict" ? "严格模式" : "普通模式"}
      </button>
    </div>}
    {controls}
    {!home && <DaySummary start={dayStartedAt} session={session} open={() => onTab("statistics")}/>}
    {alert}
  </section>;

  const dialogs = <>
    {editing && <FocusTodoEditor task={editing === "new" ? null : editing} pauseMinutes={preferences.pauseMinutes}
      close={() => setEditing(null)} changed={changed} onSelect={onSelect}/>}
    {panel === "tasks" && <Modal title="选择待办" close={close}>
      <div className="fc-options">
        {tasks.filter(task => !prefs.checked(task.id)).map(task =>
          <button type="button" className="fc-option" key={task.id} aria-pressed={task.id === selected?.id}
            onClick={() => { onSelect(task.id); close(); }}>
            <i style={{background: prefs.color(task.id)}}/><span>{task.name}</span>
            <small>{task.timerKind === "countup" ? "正计时" : task.durationMinutes + " 分钟"}</small>
          </button>)}
        <button type="button" className="fc-option" onClick={() => edit(null)}><Icon name="plus" size={16}/>添加待办</button>
      </div>
    </Modal>}
    {panel === "finish" && active && <Modal title="结束本轮专注？" close={close} busy={busy}>
      <p className="fc-finish">{current.label} · 已专注 {secondsText(focusDisplay(current, Date.now()).elapsed, false)}。按实际专注时间记录，扣除暂停时间。</p>
      {error && <p className="fw-error" role="alert">{error}</p>}
      <footer><button className="secondary" onClick={close} disabled={busy}>取消</button>
        <button className="primary" disabled={busy} onClick={() => void run(() => api.completeFocus(current.id), () => { close(); showTimer(); })}>结束并记录</button>
      </footer>
    </Modal>}
    {panel === "audio" && <Modal title="背景音" close={close}><SoundControl audio={audio}/></Modal>}
    {panel === "prefs" && <Modal title="计时设置" close={close} wide>
      <div className="fc-settings">
        <button type="button" className="secondary" onClick={() => setPanel("whitelist")}><Icon name="shield" size={16}/>白名单</button>
        <button type="button" className="secondary" onClick={() => setPanel("appearance")}><Icon name="palette" size={16}/>计时器外观</button>
      </div>
      <FocusPreferencesSettings onSaved={changed}/>
    </Modal>}
    {panel === "whitelist" && <Whitelist workspace={workspace} catalog={catalog} changed={changed} close={close}/>}
    {panel === "appearance" && <AppearanceEditor appearance={appearance} close={close}
      save={async value => { await api.saveFocusAppearance(value); await changed(); }}/>}
  </>;

  if (home) return <>{card}{dialogs}</>;

  return <div className={scene ? "fw-timer-workspace" : "fw-workspace"} ref={host} data-testid="focus-workspace">
    {scene ? <section className="fc-scene" data-phase={phase} data-testid="focus-timer">
      {quiet ? dial : <>
        <header>
          <button type="button" className="fc-link" onClick={() => void leaveTimer()}>
            <Icon name="chevronLeft"/>返回{tab === "schedule" ? "日程" : "待办"}
          </button>
          {soundButton}{settingsButton}
          {onSuspend && current && !complete && <button className="fc-tool" aria-label="悬浮计时" title="悬浮计时" onClick={onSuspend}><Icon name="pictureInPicture"/></button>}
          <button type="button" className="fc-tool" aria-label={fullscreen ? "退出全屏" : "全屏"} title={fullscreen ? "退出全屏" : "全屏"} onClick={() => void toggleFullscreen()}><Icon name="expand"/></button>
          <ThemeButton/>
        </header>
        <div className="fc-heading"><p>{current ? phaseTitle : "准备专注"}</p><h1>{current?.label ?? selected?.name ?? "快速专注"}</h1></div>
        {dial}
        <footer>
          <p>{rest ? "下一轮由你手动开始" : complete ? "本轮已记入专注统计" : paused ? "暂停额度用完后自动继续" :
            waiting ? "还可暂停 " + secondsText(current.leaveRemainingMilliseconds) : mode === "strict" ? "严格模式 · 本轮不能暂停" : "准备好后开始计时"}</p>
          {controls}
          {complete && current?.taskId && tasks.some(task => task.id === current.taskId) && !prefs.checked(current.taskId) &&
            <button type="button" className="fc-link" onClick={() => { prefs.setChecked(current.taskId!, true); void leaveTimer(); }}><Icon name="check" size={16}/>同时标记待办完成</button>}
        </footer>
      </>}
      {alert}
    </section> : <>
      <WorkspaceHeader title="专注">
        <Segmented<FocusTab> value={tab} onChange={onTab} label="专注页面"
          options={[{value: "tasks", label: "待办"}, {value: "schedule", label: "日程"}, {value: "statistics", label: "统计"}]}/>
      </WorkspaceHeader>
      {tab === "tasks" ? <div className="fc-workspace">
        <FocusTodos tasks={tasks} session={session} selectedId={selected?.id ?? null} onSelect={onSelect}
          onStart={launch} onEdit={edit} busy={busy} changed={changed} pauseMinutes={preferences.pauseMinutes}/>
        {card}
      </div> : <>
        {current && <button type="button" className="fw-resume-banner" onClick={showTimer}>
          <span className="fw-status-dot"/><span><b>{current.label}</b><small>{phaseTitle}</small></span>
          <strong>返回计时<Icon name="chevronRight" size={14}/></strong>
        </button>}
        {tab === "schedule" ? <ScheduleList date={scheduleDate} setDate={setScheduleDate} tasks={tasks} session={session}
          viewTimer={showTimer} changed={changed}/> :
          <FocusStatistics refreshKey={`${session?.id}-${session?.status}-${tasks.map(task => task.id + task.name).join("|")}`}/>}
      </>}
    </>}
    {dialogs}
  </div>;
}
