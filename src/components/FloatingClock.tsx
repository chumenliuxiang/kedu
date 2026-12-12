import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { pauseFocus, resumeFocus } from "../api";
import type { FocusState } from "../types";
import { focusDisplay, secondsText } from "../focusClock";
import { useVisibleClock } from "../hooks/useVisibleClock";
import { Icon } from "./Icon";
import "./FloatingClock.css";

type Props = {
  session: FocusState;
  restore: () => void;
  reload: () => void;
  close?: () => void;
};

export function FloatingClock({ session, restore, reload, close }: Props) {
  const now = useVisibleClock(!!close);
  const host = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { rest, leave, remaining, elapsed } = focusDisplay(session, close ? now : Date.now());
  const paused = session.status === "away";
  const resting = session.status === "resting";
  const label = paused ? "暂停剩余" : resting ? "休息中" : "正在专注";
  const canPause = !resting && session.mode === "normal" && (paused || leave > 0);
  const ms = paused ? leave : resting ? rest : remaining ?? elapsed;
  const duration = paused ? session.leaveBudgetSeconds : resting ? session.restDurationSeconds : session.durationSeconds;
  const progress = duration ? 1 - ms / (duration * 1000) : ms % 60000 / 60000;
  const value = secondsText(ms, paused || resting || remaining !== null);

  function move(x: number, y: number) {
    const el = host.current;
    if (!el) return;
    el.style.left = Math.max(0, Math.min(innerWidth - el.offsetWidth, x)) + "px";
    el.style.top = Math.max(0, Math.min(innerHeight - el.offsetHeight, y)) + "px";
  }

  useEffect(() => {
    if (!close) return;
    const clamp = () => {
      const rect = host.current?.getBoundingClientRect();
      if (rect) move(rect.left, rect.top);
    };
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, [close]);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (paused) await resumeFocus(session.id);
      else await pauseFocus(session.id);
      reload();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <div className={close ? "float-clock float-overlay" : "float-clock"} ref={host} aria-label="悬浮计时">
    <div className="float-drag" title={error || session.label} onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0 || !host.current) return;
      event.preventDefault();
      if (!close) {
        void getCurrentWindow().startDragging().catch(reason => setError(String(reason)));
        return;
      }
      const rect = host.current.getBoundingClientRect();
      drag.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={event => {
      if (drag.current) move(event.clientX - drag.current.x, event.clientY - drag.current.y);
    }} onLostPointerCapture={() => { drag.current = null; }}>
      {error || label + " · " + session.label}
    </div>
    <button type="button" className="float-time" onClick={restore} aria-label="返回计时" title="返回计时">{value}</button>
    {canPause && <button type="button" className="float-control" disabled={busy} onClick={() => void toggle()} aria-label={paused ? "继续" : "暂停"}>
      <Icon name={paused ? "play" : "pause"} size={16} strokeWidth={2.8}/>
    </button>}
    <button type="button" className="float-control" onClick={close ?? restore} aria-label={close ? "收起悬浮计时" : "恢复主窗"}>
      <Icon name={close ? "close" : "external"} size={16}/>
    </button>
    <i style={{ width: Math.min(100, Math.max(0, progress * 100)) + "%" }}/>
  </div>;
}
