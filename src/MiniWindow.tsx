import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Icon } from "./components/Icon";
import { FloatingClock } from "./components/FloatingClock";
import { focusDisplay, secondsText } from "./focusClock";
import { clockTime } from "./format";
import { usePolledQuery } from "./hooks/usePolledQuery";
import { refreshTheme } from "./theme";
import type { FocusState } from "./types";
import "./MiniWindow.css";

type MiniStatus = {
  session: FocusState | null;
  scheduled: boolean;
  upcoming: { label: string; startsAt: number } | null;
  theme: string;
  accent: string;
};

type MiniDisplay = {
  phase: "idle" | "focusing" | "away" | "resting" | "upcoming";
  label: string;
  name?: string;
  time?: string;
  dateTime?: number;
};

const dayMilliseconds = 24 * 60 * 60 * 1000;
const readStatus = async () => ({ snapshot: await invoke<MiniStatus>("get_mini_status"), now: Date.now() });

function miniDisplay({ session, scheduled, upcoming }: MiniStatus, now: number): MiniDisplay {
  if (session && session.status !== "completed") {
    const { elapsed, remaining, leave, rest } = focusDisplay(session, now);
    const name = session.label;
    if (session.status === "away") return { phase: "away", label: "暂停额度剩余", name, time: secondsText(leave) };
    if (session.status === "resting") return { phase: "resting", label: "休息剩余", name, time: secondsText(rest) };
    if (remaining === null) return { phase: "focusing", label: "已专注", name, time: secondsText(elapsed, false) };
    return { phase: "focusing", label: scheduled ? "日程剩余" : "专注剩余", name, time: secondsText(remaining) };
  }

  if (!upcoming) return { phase: "idle", label: "暂无日程" };

  const until = upcoming.startsAt - now;
  const name = upcoming.label;
  if (until <= 0) {
    return { phase: "upcoming", label: "日程即将开始", name };
  }
  if (until <= dayMilliseconds) {
    return { phase: "upcoming", label: "距日程开始", name, time: secondsText(until) };
  }

  const start = new Date(upcoming.startsAt);
  const monthAndDay = `${start.getMonth() + 1}/${start.getDate()}`;
  const year = start.getFullYear();
  const date = year === new Date(now).getFullYear() ? monthAndDay : `${year}/${monthAndDay}`;
  return { phase: "upcoming", label: "下个日程", name, time: `${date} ${clockTime(upcoming.startsAt)}`, dateTime: upcoming.startsAt };
}

export function MiniWindow() {
  const { data, state, error, reload } = usePolledQuery<Awaited<ReturnType<typeof readStatus>> | null>(readStatus, () => null, { intervalMs: 1000 });
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const { theme, accent } = data?.snapshot ?? {};

  useEffect(() => {
    if (theme && accent) void refreshTheme();
  }, [theme, accent]);

  const display: MiniDisplay = state === "error"
    ? { phase: "idle", label: "状态暂不可用" }
    : data ? miniDisplay(data.snapshot, data.now) : { phase: "idle", label: "正在读取状态…" };
  const fullLabel = [display.label, display.name].filter(Boolean).join(" · ");

  async function restore() {
    setRestoring(true);
    setRestoreError("");
    try {
      await invoke("restore_main_window");
    } catch (reason) {
      setRestoreError(String(reason));
    } finally {
      setRestoring(false);
    }
  }

  const live = data?.snapshot.session;
  if (live && live.status !== "completed" && !error && !restoreError) {
    return <FloatingClock session={live} restore={restore} reload={reload}/>;
  }
  return (
    <main className="mini-window" data-phase={display.phase} aria-label="刻度小窗">
      <div className="mini-window-content" onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        void getCurrentWindow().startDragging().catch(reason => console.warn("无法拖动小窗", reason));
      }}>
        <div id="mini-window-label" className="mini-window-label" role="status" title={error || fullLabel}>
          <span>{display.label}</span>
          {display.name && <span className="mini-window-name">{display.name}</span>}
        </div>
        {display.time && (display.dateTime === undefined
          ? <div className="mini-window-time" role="timer" aria-labelledby="mini-window-label">{display.time}</div>
          : <time className="mini-window-time mini-window-date" dateTime={new Date(display.dateTime).toISOString()}>{display.time}</time>)}
      </div>
      <button type="button" className="mini-window-restore" aria-label="恢复主窗" title={restoreError ? `无法恢复主窗：${restoreError}` : "恢复主窗"} disabled={restoring} onClick={() => void restore()}>
        <Icon name="external" size={15}/>
      </button>
      {restoreError && <span className="visually-hidden" role="alert">无法恢复主窗</span>}
    </main>
  );
}
