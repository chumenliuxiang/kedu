import { useEffect, useRef } from "react";
import type { FocusState, FocusAppearance, FocusTask } from "../types";
import { focusDisplay, secondsText } from "../focusClock";
import { clockTime } from "../format";
import { useVisibleClock } from "../hooks/useVisibleClock";
import { Icon } from "./Icon";
import "./FocusDial.css";

export function ClockDigits({ value, style }: { value: string; style: FocusAppearance["style"] }) {
  const segments: Record<string, string> = { "0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc", "5": "afgcd", "6": "afgecd", "7": "abc", "8": "abcdefg", "9": "abfgcd" };
  const paths: Record<string, string> = { a: "M4 1H16L18 3 16 5H4L2 3Z", b: "M17 5L19 3 21 5V16L19 18 17 16Z", c: "M17 20L19 18 21 20V31L19 33 17 31Z", d: "M4 31H16L18 33 16 35H4L2 33Z", e: "M0 20L2 18 4 20V31L2 33 0 31Z", f: "M0 5L2 3 4 5V16L2 18 0 16Z", g: "M4 16H16L18 18 16 20H4L2 18Z" };
  return <span className={`fw-digits fw-digits-${style}`} role="img" aria-label={value}>{style === "flip" ? value.split(":").map((part, index) => <span className="fw-flip-part" aria-hidden="true" key={index}>{part}</span>) : style === "digital" ? value.split("").map((character, index) => character === ":" ? <svg className="fw-digit-colon" viewBox="0 0 8 36" aria-hidden="true" key={index}><circle cx="4" cy="11" r="1.6"/><circle cx="4" cy="25" r="1.6"/></svg> : <svg viewBox="0 0 22 36" aria-hidden="true" key={index}>{Object.entries(paths).map(([segment, d]) => <path key={segment} d={d} opacity={segments[character]?.includes(segment) ? 1 : .06}/>)}</svg>) : <span aria-hidden="true">{value}</span>}</span>;
}

type DialProps = {
  session: FocusState | null;
  task: FocusTask | null;
  appearance: FocusAppearance;
  onBoundary: () => void;
  edit: () => void;
  choose: () => void;
  immersive?: boolean;
  quiet?: boolean;
};

const ticks = Array.from({ length: 60 }, (_, index) => {
  const major = index % 5 === 0;
  return <path key={index} className={major ? "major" : ""} d={major ? "M0-97v11" : "M0-97v6.2"}
    strokeWidth={major ? 2.7 : 2.2} transform={`rotate(${index * 6})`}/>;
});

function TickRing({ progress }: { progress: number }) {
  const part = Math.max(0, Math.min(1, progress));
  const current = Math.round(part * 60);
  const start = current % 60;
  return <svg className="fd-ring" viewBox="-105 -105 210 210" strokeLinecap="round" aria-hidden="true">
    <g className="fd-past">{ticks.slice(current === 60 ? 1 : 0, current)}</g>
    {current < 60 && <g className="fd-left">{ticks.slice(start + 1)}</g>}
    <circle cy="-92" r="4.8" fill="currentColor" stroke="var(--kd-surface)" strokeWidth="2.1" transform={`rotate(${360 * part})`}/>
  </svg>;
}

// Wall time is only used for interpolation. The backend owns the session and all transitions.
export function FocusDial({ session, task, appearance, onBoundary, edit, choose, immersive, quiet }: DialProps) {
  const phase = session?.status;
  const now = useVisibleClock(!!session && phase !== "completed");
  const countdown = task?.timerKind !== "countup";
  const display = session ? focusDisplay(session, now) : {
    remaining: countdown ? (task?.durationMinutes ?? 25) * 60_000 : null,
    elapsed: 0, leave: 0, rest: 0,
  };
  const { elapsed, remaining, rest, leave } = display;
  const paused = phase === "away", resting = phase === "resting", done = phase === "completed";
  const ms = resting ? rest : paused ? leave : done ? elapsed : remaining ?? elapsed;
  const time = secondsText(ms, paused || resting || (!done && remaining !== null));
  const boundary = resting || paused ? ms === 0 : phase === "focusing" && remaining === 0;
  const requested = useRef("");
  useEffect(() => {
    const key = `${session?.id}-${phase}`;
    if (!boundary) { requested.current = ""; return; }
    if (requested.current !== key) { requested.current = key; onBoundary(); }
  }, [boundary, session?.id, phase, onBoundary]);

  const limit = session && (resting ? session.restDurationSeconds : paused ? session.leaveBudgetSeconds : session.durationSeconds);
  const progress = !session ? 0 : done ? 1 : limit ? 1 - ms / (1000 * limit) : (ms % 60_000) / 60_000;
  const title = session?.label ?? task?.name ?? "快速专注";
  const label = paused ? "暂停剩余" : resting ? "放松一下" : done ? "本次专注" :
    remaining === null ? "正计时" : session ? "剩余时间" : "";
  const line = paused ? (remaining === null ? "已专注 " : "专注剩余 ") + secondsText(remaining ?? elapsed, remaining !== null)
    : resting ? "已专注 " + secondsText(elapsed, false)
    : done ? "已完成一轮" : !session || !immersive ? title
    : remaining === null ? "开始于 " + clockTime(session.startedAt) : "预计 " + clockTime(session.observedAt + (session.remainingMilliseconds ?? 0)) + " 结束";
  const style = immersive ? appearance.style : "normal";

  if (quiet) return <div className="fd-quiet"><ClockDigits value={time} style="flip"/></div>;
  return <div className="fd-space" data-testid="focus-clock">
    <div className={`fd-watch fd-size-${immersive ? appearance.size : "normal"}`}>
      <TickRing progress={progress}/>
      <div className={`fd-center${time.length > 5 ? " fd-long" : ""}${label ? " fd-caption" : ""}`}>
        {label && <span>{label}</span>}
        {session ? <ClockDigits value={time} style={style}/> :
          <button type="button" aria-label={task ? "修改时长" : "添加待办"} className="fd-edit" onClick={edit}>
            <ClockDigits value={time} style="normal"/>
          </button>}
        {session ? <span className="fd-task" title={title}>{line}</span> :
          <button type="button" className="fd-task" onClick={choose} aria-label="选择待办" title={title}>
            <span>{line}</span><Icon name="chevronDown" size={14}/>
          </button>}
      </div>
    </div>
  </div>;
}
