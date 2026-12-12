import { useEffect, useId, useRef, useState, type CSSProperties, type SubmitEvent } from "react";
import { deleteFocusTask, saveFocusTask } from "../api";
import { todoColors, useTodoPreferences } from "../focusTodos";
import type { FocusState, FocusTask } from "../types";
import { Icon } from "./Icon";
import "./FocusTodos.css";

type SharedProps = {
  pauseMinutes: number;
  onSelect: (id: number) => void;
  changed: () => Promise<void>;
};

type TodosProps = SharedProps & {
  tasks: FocusTask[];
  session: FocusState | null;
  selectedId: number | null;
  onStart: (task: FocusTask) => void;
  onEdit: (task: FocusTask | null) => void;
  busy: boolean;
};

type EditorProps = SharedProps & {
  task: FocusTask | null;
  close: () => void;
};

const colorStyle = (color: string) => ({ "--todo-color": color } as CSSProperties);
const colorNames = ["靛蓝", "青绿", "橙色", "紫色", "天蓝", "玫红"];

function RoundProgress({ count, goal }: { count: number; goal: number }) {
  if (!goal) return <span>今日 {count} 轮</span>;
  const summary = `今天已完成 ${count} 轮，目标 ${goal} 轮`;
  return <span className="ft-rounds" role="img" aria-label={summary} title={summary}>
    {Array.from({ length: Math.min(goal, 5) }, (_, index) => {
      const filled = index < count;
      return <svg key={index} className={filled ? "ft-full" : undefined} aria-hidden="true"
        width="15" height="15" viewBox="0 0 24 24" stroke="currentColor" strokeLinecap="round" fill="none">
        <path d="M12 7C6 4 2 8 2.5 13.8S8 21 12 21s9-1.5 9.5-7.2S18 4 12 7Z" strokeWidth="1.7" fill={filled ? "currentColor" : "none"}/>
        <path d="M11 7Q9 3 6 3.5l2 3m4 0q1-4 5-4l-2 3m-3 2 1-6" strokeWidth="1.4"/>
        <path d="M6.3 13q0-2 2-3" stroke={filled ? "white" : "currentColor"} strokeWidth="1.65"/>
      </svg>;
    })}
    <small>{count} / {goal}</small>
  </span>;
}

export function FocusTodos({ tasks, session, selectedId, onSelect, onStart, onEdit, busy }: TodosProps) {
  const prefs = useTodoPreferences();
  const [expanded, setExpanded] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const disclosure = useRef<HTMLButtonElement>(null);
  const heading = useId();
  const completedList = useId();
  const current = session && session.status !== "completed" ? session : null;
  const pending = tasks.filter(task => !prefs.checked(task.id));
  const finished = tasks.filter(task => prefs.checked(task.id));

  useEffect(() => {
    scroll.current?.querySelector(".ft-row.is-selected")?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  function toggle(task: FocusTask, done: boolean) {
    const index = pending.indexOf(task);
    const next = done ? task : pending[index + 1] ?? pending[index - 1];
    prefs.toggle(task.id);
    if (!current && next && (done || selectedId === task.id)) onSelect(next.id);
    // A checked row moves between lists. Keep keyboard focus on the next usable control.
    requestAnimationFrame(() => {
      const checkbox = scroll.current?.querySelector<HTMLButtonElement>(`[data-todo-check="${next?.id}"]`);
      (checkbox ?? disclosure.current)?.focus();
    });
  }

  function row(task: FocusTask, done: boolean) {
    const active = current?.taskId === task.id;
    const blocked = Boolean(current && !active);
    const selected = current ? active : selectedId === task.id;
    const verb = active ? "返回" : "开始";
    const strict = task.mode === "strict";
    const duration = task.timerKind === "countup" ? "正计时" : `${task.durationMinutes} 分钟`;
    return <li key={task.id} className={`ft-row${selected ? " is-selected" : ""}${done ? " is-checked" : ""}`} style={colorStyle(prefs.color(task.id))}>
      <button type="button" className="ft-check" data-todo-check={task.id} aria-pressed={done}
        aria-label={`${done ? "恢复" : "完成"}${task.name}`} disabled={busy || active}
        title={active ? "请先完成本轮计时" : done ? "恢复待办" : "标记完成"}
        onClick={() => toggle(task, done)}>
        <span>{done && <Icon name="check" size={14} strokeWidth={2.5}/>}</span>
      </button>
      <button type="button" className="ft-select" title={task.name} disabled={busy || blocked}
        aria-pressed={selected} onClick={() => active ? onStart(task) : onSelect(task.id)}>
        <span className="ft-title"><b>{task.name}</b>
          {strict && <span className="ft-guard" title="严格模式"><Icon name="shield" size={14}/><span className="visually-hidden">严格模式</span></span>}
        </span>
        <span className="ft-detail"><Icon name="clock" size={13}/>{duration}<i aria-hidden="true"/>
          <RoundProgress count={task.todayCompleted} goal={prefs.goal(task.id)}/>
        </span>
      </button>
      {(!done || active) && <button type="button" className="ft-launch" disabled={busy || blocked}
        title={blocked ? "本轮结束后可开始其他待办" : undefined}
        aria-label={verb + task.name} onClick={() => onStart(task)}><Icon name="play" size={13}/>{verb}</button>}
      <button type="button" className="ft-edit" aria-label={`管理待办 ${task.name}`} disabled={busy || active}
        title={active ? "本轮结束后可修改当前待办" : "编辑或删除待办"} onClick={() => onEdit(task)}>
        <Icon name="more" size={20} strokeWidth={0}/>
      </button>
    </li>;
  }

  return <section className="kd-card ft-todos" aria-labelledby={heading}>
    <header className="ft-heading">
      <h2 id={heading}>我的待办</h2>
      <span aria-live="polite"><span className="visually-hidden">待完成 </span>{pending.length}</span>
      <button type="button" className="ft-add" disabled={busy} onClick={() => onEdit(null)}>
        <Icon name="plus" size={16} strokeWidth={2.2}/>添加待办
      </button>
    </header>
    <div className="ft-scroll" ref={scroll}>
      {pending.length > 0 ? <ul className="ft-list">{pending.map(task => row(task, false))}</ul>
        : tasks.length > 0 ? <p className="ft-finished" role="status">今天的待办已全部完成。</p>
        : <div className="ft-empty">
          <span><Icon name="list" size={28}/></span>
          <h3>还没有待办</h3>
          <p>添加一件想专心完成的事，例如读书 25 分钟。</p>
        </div>}
      {finished.length > 0 && <>
        <button type="button" className="ft-disclosure" ref={disclosure} aria-expanded={expanded} aria-controls={completedList}
          onClick={() => {
            setExpanded(!expanded);
            if (!expanded) requestAnimationFrame(() => scroll.current?.querySelector(".ft-row.is-checked")?.scrollIntoView({ block: "nearest" }));
          }}>
          <Icon name={expanded ? "chevronDown" : "chevronRight"} size={15}/>已完成<span>{finished.length}</span>
        </button>
        <ul id={completedList} className="ft-list" hidden={!expanded}>
          {expanded && finished.map(task => row(task, true))}
        </ul>
      </>}
    </div>
  </section>;
}

export function FocusTodoEditor({ task, pauseMinutes, close, changed, onSelect }: EditorProps) {
  const prefs = useTodoPreferences();
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const title = useId();
  const [name, setName] = useState(task?.name ?? "");
  const [color, setColor] = useState<string>(task ? prefs.color(task.id) : todoColors[0]);
  const [kind, setKind] = useState(task?.timerKind ?? "countdown");
  const [minutes, setMinutes] = useState(String(task?.durationMinutes ?? 25));
  const [goal, setGoal] = useState(String(task ? prefs.goal(task.id) : 1));
  const [strict, setStrict] = useState(task?.mode === "strict");
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A refresh failure after an IPC write must never resubmit the same creation.
  const [committed, setCommitted] = useState<number | "deleted" | null>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    if (deleting) cancel.current?.focus();
    else nameInput.current?.focus();
  }, [deleting]);

  function dismiss() {
    if (busy) return;
    if (deleting && !committed) { setDeleting(false); setError(""); }
    else close();
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    let result = committed;
    try {
      if (!result) {
        if (deleting && task) {
          await deleteFocusTask(task.id);
          prefs.remove(task.id);
          result = "deleted";
        } else {
          const duration = Number(minutes);
          const saved = await saveFocusTask({
            id: task?.id, name: name.trim(), timerKind: kind, mode: strict ? "strict" : "normal",
            durationMinutes: kind === "countup" && !(Number.isInteger(duration) && duration >= 1 && duration <= 720) ? 25 : duration,
          });
          prefs.save(saved.id, color, Number(goal));
          result = saved.id;
        }
        setCommitted(result);
      }
      await changed();
      if (result !== "deleted") onSelect(result);
      close();
    } catch (reason) {
      setError((result ? "待办已更新，刷新失败。" : "") + String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <dialog className="ft-editor" ref={dialog} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <header>
      <h2 id={title}>{deleting ? "删除待办？" : task ? "编辑待办" : "添加待办"}</h2>
      <button type="button" className="ft-close" disabled={busy} aria-label="关闭" onClick={close}><Icon name="close"/></button>
    </header>
    <form onSubmit={submit}>
      {deleting ? <p className="ft-warning">删除「{task?.name}」后，已完成的专注记录会保留。</p> :
        <fieldset className="ft-fields" disabled={busy || Boolean(committed)}>
          <label className="ft-name">待办名称
            <input ref={nameInput} value={name} onChange={event => setName(event.target.value)}
              required maxLength={100} placeholder="例如，英语精读"/>
          </label>
          <div className="ft-colors" role="group" aria-label="待办颜色">
            {todoColors.map((value, i) => <button type="button" key={value} className="ft-swatch" style={colorStyle(value)}
              aria-pressed={color === value} aria-label={colorNames[i]} title={colorNames[i]} onClick={() => setColor(value)}>
              {color === value && <Icon name="check" size={13} strokeWidth={3}/>}
            </button>)}
          </div>
          <div className="ft-field">
            <b>计时方式</b>
            <div className="ft-kinds" role="group" aria-label="计时方式">
              {(["countdown", "countup"] as const).map(type => <button type="button" className="ft-kind" key={type}
                aria-pressed={kind === type} onClick={() => setKind(type)}>{type === "countdown" ? "倒计时" : "正计时"}</button>)}
            </div>
          </div>
          {kind === "countdown" && <>
            <div className="ft-presets" role="group" aria-label="快捷时长">
              {[15, 25, 35, 45, 60].map(value => <button type="button" className="ft-preset" key={value}
                aria-pressed={Number(minutes) === value} onClick={() => setMinutes(String(value))}>{value} 分</button>)}
            </div>
            <label className="ft-field">每轮时长
              <span><input type="number" aria-label="每轮时长" required min={1} max={720} value={minutes}
                onChange={event => setMinutes(event.target.value)}/>分钟</span>
            </label>
          </>}
          <label className="ft-field">
            <span>每日目标<small>0 表示不限轮数</small></span>
            <span><input type="number" aria-label="每日目标" required min={0} max={99} value={goal}
              onChange={event => setGoal(event.target.value)}/>轮</span>
          </label>
          <label className="ft-field ft-strict">
            <span>严格模式<small>严格模式下不可暂停，可提前完成。{!strict && (pauseMinutes ? `普通模式每轮可暂停 ${pauseMinutes} 分钟。` : "普通模式的暂停功能已关闭。")}</small></span>
            <input type="checkbox" aria-label="严格模式" checked={strict} onChange={event => setStrict(event.target.checked)}/>
          </label>
        </fieldset>}
      {error && <p className="ft-error" role="alert">{error}</p>}
      <footer>
        {task && !deleting && !committed && <button type="button" className="ft-delete" disabled={busy}
          onClick={() => { setError(""); setDeleting(true); }}>删除</button>}
        <button type="button" ref={cancel} className="ft-cancel" disabled={busy} onClick={dismiss}>{committed ? "关闭" : "取消"}</button>
        <button type="submit" className={deleting && !committed ? "danger" : "primary"}
          disabled={busy || (!deleting && !name.trim())}>
          {busy ? "处理中…" : committed ? "重新加载" : deleting ? "删除待办" : "保存待办"}
        </button>
      </footer>
    </form>
  </dialog>;
}
