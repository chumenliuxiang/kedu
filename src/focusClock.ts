import type { FocusState } from "./types";

export function secondsText(milliseconds: number, remaining = true) {
  const seconds = Math.max(0, remaining ? Math.ceil(milliseconds / 1000) : Math.floor(milliseconds / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, "0");
  const tail = `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
  return hours ? `${String(hours).padStart(2, "0")}:${tail}` : tail;
}

export function focusDisplay(session: FocusState, now: number) {
  const delta = Math.max(0, now - session.observedAt);
  const learning = session.status === "focusing";
  const remaining = session.remainingMilliseconds === null ? null : Math.max(0, session.remainingMilliseconds - (learning ? delta : 0));
  const elapsed = session.elapsedMilliseconds + (learning ? Math.min(delta, session.remainingMilliseconds ?? delta) : 0);
  const leave = Math.max(0, session.leaveRemainingMilliseconds - (session.status === "away" ? delta : 0));
  // The visible clock can be one tick behind a new phase snapshot.
  const observedNow = Math.max(now, session.observedAt);
  const rest = Math.max(0, Math.min(session.restDurationSeconds * 1000, (session.breakEndsAt ?? observedNow) - observedNow));
  return { remaining, elapsed, leave, rest };
}
