import { useId, useLayoutEffect, useState } from "react";
import { minutesBetween, validScheduleDuration } from "../scheduleEditor";
import { scheduleEnd, scheduleMinute } from "../scheduleTime";
import "./ScheduleTimeFields.css";

type Props = {
  start: string;
  minutes: number;
  onChange: (start: string, minutes: number) => void;
  onValidityChange: (valid: boolean) => void;
};

export function ScheduleTimeFields({ start, minutes, onChange, onValidityChange }: Props) {
  const errorId = useId();
  // Preserve an unfinished or out-of-range end time so either endpoint can
  // be corrected without replacing the user's edit with the previous value.
  const [draftEnd, setDraftEnd] = useState<string | null>(null);
  useLayoutEffect(() => setDraftEnd(null), [minutes]);

  const startMinute = scheduleMinute(start);
  const duration = draftEnd === null ? minutes : minutesBetween(start, draftEnd);
  const valid = startMinute !== null && duration !== null && validScheduleDuration(duration);
  const end = draftEnd ?? (valid ? scheduleEnd({ start, durationMinutes: minutes }).slice(-5) : "");
  const nextDay = startMinute !== null && end !== "" && end < start;
  const error = duration === 0 && draftEnd !== null ? "开始和结束时间不能相同"
    : duration !== null && Number.isFinite(duration) && !validScheduleDuration(duration) ? "时长须为 1 到 720 分钟" : "";
  useLayoutEffect(() => onValidityChange(valid), [valid, onValidityChange]);

  function changeEnd(from: string, to: string) {
    const length = minutesBetween(from, to);
    if (length !== null && validScheduleDuration(length)) {
      setDraftEnd(null);
      onChange(from, length);
    } else {
      setDraftEnd(to);
      if (from !== start) onChange(from, minutes);
    }
  }

  return <div className="schedule-time-fields">
    <label>开始时间
      <input type="time" name="start" aria-label="开始时间" value={start} required
        onChange={event => draftEnd === null ? onChange(event.target.value, minutes) : changeEnd(event.target.value, draftEnd)}/>
    </label>
    <label><span>结束时间{nextDay && <small>次日</small>}</span>
      <input type="time" name="end" aria-label="结束时间" value={end} required
        aria-invalid={Boolean(error && draftEnd !== null)} aria-describedby={error ? errorId : undefined}
        onChange={event => changeEnd(start, event.target.value)}/>
    </label>
    <label>时长（分钟）
      <input type="number" name="durationMinutes" aria-label="时长（分钟）" min={1} max={720} required
        value={duration !== null && Number.isFinite(duration) ? duration : ""}
        aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
        onChange={event => {
          setDraftEnd(null);
          onChange(start, event.target.valueAsNumber);
        }}/>
    </label>
    {error && <p className="fw-error" id={errorId} role="alert">{error}</p>}
  </div>;
}
