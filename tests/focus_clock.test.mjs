// node --experimental-strip-types --test tests/focus_clock.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { focusDisplay, secondsText } from "../src/focusClock.ts";

const sample = {
  observedAt: 10_000, status: "focusing", elapsedMilliseconds: 60_000,
  remainingMilliseconds: 1_440_000, leaveRemainingMilliseconds: 300_000,
  restDurationSeconds: 300, breakEndsAt: null,
};

test("clock interpolation caps time after sleep and never subtracts time for stale UI ticks", () => {
  assert.equal(focusDisplay(sample, 9_800).remaining, 1_440_000);
  const afterSleep = focusDisplay(sample, 10_000_000);
  assert.equal(afterSleep.remaining, 0);
  assert.equal(afterSleep.elapsed, 1_500_000);
  assert.equal(sample.elapsedMilliseconds, 60_000);
});

test("a pause consumes the leave budget without advancing the task", () => {
  const paused = { ...sample, status: "away" };
  assert.deepEqual(focusDisplay(paused, 20_000), {
    remaining: 1_440_000, elapsed: 60_000, leave: 290_000, rest: 0,
  });
  assert.equal(focusDisplay(paused, 910_000).leave, 0);
});

test("count up rounds keep elapsed seconds, including times beyond an hour", () => {
  const up = focusDisplay({ ...sample, remainingMilliseconds: null }, 3_550_912);
  assert.equal(up.remaining, null);
  assert.equal(secondsText(up.elapsed, false), "01:00:00");
  assert.equal(secondsText(1), "00:01");
  assert.equal(secondsText(-1), "00:00");
  assert.equal(secondsText(43_200_000), "12:00:00");
});

test("break end is absolute and separate from the recorded duration", () => {
  const rest = { ...sample, status: "resting", breakEndsAt: 310_000 };
  assert.equal(focusDisplay(rest, 9_000).rest, 300_000);
  assert.equal(focusDisplay(rest, 215_000).rest, 95_000);
  assert.equal(focusDisplay(rest, 510_000).rest, 0);
  assert.equal(focusDisplay(rest, 510_000).elapsed, 60_000);
});
