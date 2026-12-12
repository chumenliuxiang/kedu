import type { FocusState, ScheduleImportItem, ScheduleItem } from "./types";

export function scheduleMinute(start: string) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(start);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

// Wall-clock minutes put adjacent dates on one scale for overlap checks,
// regardless of how many actual hours there are on a local calendar day.
export function scheduleDayMinute(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const midnight = new Date(`${date}T00:00:00Z`);
  const value = midnight.getTime();
  return Number.isFinite(value) && midnight.toISOString().slice(0, 10) === date ? value / 60_000 : null;
}

export function scheduleLocalBounds(item: Pick<ScheduleItem, "date" | "start" | "durationMinutes">) {
  const start = new Date(`${item.date}T${item.start}:00`);
  const minutes = scheduleMinute(item.start);
  // A nonexistent local time, such as one during a DST jump, never starts.
  if (minutes === null || start.getHours() * 60 + start.getMinutes() !== minutes) return null;
  return { start: start.getTime(), end: start.getTime() + item.durationMinutes * 60_000 };
}

export function scheduleEnd(item: Pick<ScheduleImportItem, "start" | "durationMinutes">) {
  const start = scheduleMinute(item.start);
  if (start === null) return "—";
  const end = start + item.durationMinutes;
  const hours = String(Math.floor(end / 60) % 24).padStart(2, "0");
  const minutes = String(end % 60).padStart(2, "0");
  return `${end >= 1440 ? "次日 " : ""}${hours}:${minutes}`;
}

export function scheduleStatus(item: ScheduleItem, session: FocusState | null, now: number) {
  if (item.started) {
    if (session && item.startedFocusId === session.id) {
      if (session.status === "focusing") return "进行中";
      if (session.status === "away") return "暂停中";
    }
    return item.completionReason === "manual" ? "提前完成" : "已结束";
  }
  if (!item.enabled) return "已关闭";
  const times = scheduleLocalBounds(item);
  if (!times) return "时间无效";
  if (now >= times.end) return "已错过";
  if (now < times.start) return "待开始";
  return session?.status === "focusing" || session?.status === "away" ? "等待上一轮" : "即将开始";
}

export function scheduleRows(items: ScheduleItem[], session: FocusState | null, now: number) {
  const rows = items.map(item => ({ item, status: scheduleStatus(item, session, now) }));
  const next = rows.find(row => ["待开始", "等待上一轮", "即将开始"].includes(row.status));
  return rows.map(row => ({
    ...row,
    active: row.status === "进行中" || row.status === "暂停中",
    done: row.status === "已结束" || row.status === "提前完成",
    next: row === next,
    canToggle: !row.item.started && (scheduleLocalBounds(row.item)?.end ?? 0) > now,
  }));
}

// Include an overnight slot in today's view until it finishes. It still
// belongs to the original date for bulk changes and imports.
export function carryIntoToday(item: ScheduleItem, session: FocusState | null, now: number) {
  if (item.started) return item.startedFocusId === session?.id &&
    (session?.status === "focusing" || session?.status === "away");
  const range = scheduleLocalBounds(item);
  return !!(item.enabled && range && range.start <= now && now < range.end);
}
