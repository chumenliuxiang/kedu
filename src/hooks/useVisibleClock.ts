import { useSyncExternalStore } from "react";

// One visible clock for the sidebar, schedule and dial. Always sample wall
// time on wake instead of counting the ticks that a hidden window missed.
const subscribers = new Set<() => void>();
let now = Date.now();
let timer: number | undefined;
const sample = () => {
  now = Date.now();
  subscribers.forEach(notify => notify());
};

function onVisibilityChange() {
  window.clearInterval(timer);
  if (!document.hidden) {
    sample();
    timer = window.setInterval(sample, 1000);
  }
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    document.addEventListener("visibilitychange", onVisibilityChange);
    onVisibilityChange();
  }
  return () => {
    subscribers.delete(notify);
    if (subscribers.size === 0) {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  };
}

const idle = () => () => {};
const snapshot = () => now;
const disabled = () => 0;

export function useVisibleClock(enabled = true) {
  return useSyncExternalStore(enabled ? subscribe : idle, enabled ? snapshot : disabled);
}
