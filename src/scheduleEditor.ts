import { scheduleDayMinute, scheduleMinute } from "./scheduleTime.ts";
import { dateKey } from "./statisticsDates.ts";
import type { ScheduleItem } from "./types";

const dayMinutes = 24 * 60;

export function validScheduleDuration(minutes: number) {
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 720;
}

export function minutesBetween(start: string, end: string) {
  const from = scheduleMinute(start);
  const to = scheduleMinute(end);
  if (from === null || to === null) return null;
  return (to - from + dayMinutes) % dayMinutes;
}

// Keep all dates on the same wall-clock scale as the native overlap check.
function occupied(items: ScheduleItem[], ignoreId?: number) {
  return items.flatMap(item => {
    if (ignoreId !== undefined && item.id === ignoreId) return [];
    const day = scheduleDayMinute(item.date);
    const minute = scheduleMinute(item.start);
    if (day === null || minute === null || !validScheduleDuration(item.durationMinutes)) return [];
    const start = day + minute;
    return [{ item, start, end: start + item.durationMinutes }];
  }).sort((a, b) => a.start - b.start);
}

export function findScheduleConflict(
  date: string, start: string, minutes: number, items: ScheduleItem[], ignoreId?: number,
): ScheduleItem | undefined {
  const day = scheduleDayMinute(date);
  const minute = scheduleMinute(start);
  if (day === null || minute === null || !validScheduleDuration(minutes)) return;
  const from = day + minute;
  return occupied(items, ignoreId).find(slot => slot.start < from + minutes && slot.end > from)?.item;
}

export function suggestScheduleStart(date: string, items: ScheduleItem[], now: number, minutes = 25): string {
  const day = scheduleDayMinute(date);
  const local = new Date(now);
  const today = dateKey(local);
  if (day === null || date < today || !validScheduleDuration(minutes) || !Number.isFinite(local.getTime())) return "";
  const slots = occupied(items);
  const earliest = date === today ? local.getHours() * 60 + local.getMinutes() + 1 : 0;
  const preferred = date === today ? Math.ceil(earliest / 5) * 5 : 9 * 60;

  const firstGap = (from: number) => {
    let candidate = day + from;
    for (const slot of slots) {
      if (candidate + minutes <= slot.start) break;
      candidate = Math.max(candidate, slot.end);
    }
    const minute = candidate - day;
    if (minute >= dayMinutes) return "";
    return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  };

  // Try the less convenient hours only when the preferred range is booked.
  return firstGap(preferred) || firstGap(earliest);
}
