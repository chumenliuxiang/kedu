import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { isDesktop } from "./api";
import { dateKey } from "./statisticsDates";

export const todoColors = ["#6166e9", "#239e92", "#d88a3b", "#9266ce", "#5889ce", "#d66e8a"] as const;
const demo = !isDesktop() && new URLSearchParams(window.location.search).get("demo") === "1";
const demoGoals = [4, 2, 3, 1, 0, 1];
const storageKey = demo ? "kedu.focus.todos.demo.v1" : "kedu.focus.todos.v1";

// Only per-task display preferences live here. Actual progress comes from FocusTask.
type Preference = { color?: string; goal?: number; checkedDate?: string };
type Preferences = Record<number, Preference>;

// Match the statistical day used by the native counters, including a custom day start.
export const TodoDay = createContext<string | null>(null);

function readPreferences(): Preferences {
  const entries: Preferences = {};
  const day = dateKey(new Date());
  try {
    const saved = localStorage.getItem(storageKey);
    if (demo && saved === null && new Date().getHours() * 60 + new Date().getMinutes() >= 590) {
      entries[6] = { checkedDate: day };
    }
    const raw = JSON.parse(saved ?? "{}");
    for (const [key, item] of Object.entries(raw)) {
      const id = Number(key);
      if (!Number.isSafeInteger(id) || id <= 0 || !item || typeof item !== "object") continue;
      const { color, goal, checkedDate } = item as Preference;
      const pref: Preference = {};
      if (todoColors.some(value => value === color)) pref.color = color;
      if (goal != null && Number.isInteger(goal) && goal >= 0 && goal <= 99) pref.goal = goal;
      if (typeof checkedDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(checkedDate)) pref.checkedDate = checkedDate;
      entries[id] = pref;
    }
  } catch { /* Storage can be unavailable in a private WebView. */ }
  return entries;
}

const subscribers = new Set<() => void>();
let snapshot = readPreferences();
const getSnapshot = () => snapshot;

function publish(entries: Preferences) {
  snapshot = entries;
  subscribers.forEach(notify => notify());
}

function onStorage(event: StorageEvent) {
  if (event.key === storageKey || event.key === null) publish(readPreferences());
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) window.addEventListener("storage", onStorage);
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) window.removeEventListener("storage", onStorage);
  };
}

function update(id: number, patch: Preference | null) {
  const entries = { ...snapshot };
  if (patch) entries[id] = { ...entries[id], ...patch };
  else delete entries[id];
  try { localStorage.setItem(storageKey, JSON.stringify(entries)); }
  catch { /* Keep this session usable even when persistence is unavailable. */ }
  publish(entries);
}

export function useTodoPreferences() {
  const day = useContext(TodoDay) ?? dateKey(new Date());
  const entries = useSyncExternalStore(subscribe, getSnapshot);
  return useMemo(() => ({
    color: (id: number) => entries[id]?.color ?? todoColors[Math.abs(id - 1) % todoColors.length],
    goal: (id: number) => entries[id]?.goal ?? (demo ? demoGoals[id - 1] : undefined) ?? 0,
    checked: (id: number) => entries[id]?.checkedDate === day,
    toggle: (id: number) => update(id, { checkedDate: snapshot[id]?.checkedDate === day ? undefined : day }),
    setChecked: (id: number, checked: boolean) => update(id, { checkedDate: checked ? day : undefined }),
    save: (id: number, color: string, goal: number) => update(id, { color, goal }),
    remove: (id: number) => update(id, null),
  }), [entries, day]);
}
