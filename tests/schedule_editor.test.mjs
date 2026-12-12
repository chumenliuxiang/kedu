// node --experimental-strip-types --test tests/schedule_editor.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { findScheduleConflict, minutesBetween, suggestScheduleStart, validScheduleDuration } from "../src/scheduleEditor.ts";
import { scheduleEnd } from "../src/scheduleTime.ts";

const today = "2028-02-29";
const tomorrow = "2028-03-01";
const yesterday = "2028-02-28";
const at = (hour, minute) => new Date(2028, 1, 29, hour, minute, 15).getTime();
const slot = (id, date, start, durationMinutes) => ({
  id, date, start, durationMinutes, enabled: true, started: false, label: String(id), sourceName: "测试", mode: "normal",
});

test("editing the end time round trips midnight, one minute and twelve hours", () => {
  for (const [start, expected, length] of [
    ["09:00", "09:25", 25], ["23:59", "次日 00:00", 1],
    ["23:00", "次日 01:00", 120], ["18:15", "次日 06:15", 720],
  ]) {
    assert.equal(scheduleEnd({ start, durationMinutes: length }), expected);
    assert.equal(minutesBetween(start, expected.slice(-5)), length);
    assert.ok(validScheduleDuration(length));
  }
});

test("incomplete times, zero duration and intervals longer than 12 hours cannot be saved", () => {
  assert.equal(minutesBetween("", "18:15"), null);
  assert.equal(minutesBetween("18:15", "24:15"), null);
  assert.equal(minutesBetween("08:30", "08:30"), 0);
  assert.equal(minutesBetween("08:30", "08:29"), 1439);
  for (const invalid of [Number.NaN, -1, 0, 1.5, 721, 1439]) assert.equal(validScheduleDuration(invalid), false);
});

test("overlap checks ignore the edited slot, reserve disabled slots and allow touching endpoints", () => {
  const a = slot(1, today, "09:00", 60);
  const b = { ...slot(2, today, "10:00", 30), enabled: false };
  assert.equal(findScheduleConflict(today, "08:35", 25, [a, b]), undefined);
  assert.equal(findScheduleConflict(today, "09:10", 50, [a, b], a.id), undefined);
  assert.equal(findScheduleConflict(today, "09:10", 51, [a, b], a.id), b);
  assert.equal(findScheduleConflict(today, "08:59", 90, [b, a]), a);
  assert.equal(findScheduleConflict(today, "10:30", 15, [a, b]), undefined);
});

test("conflicts account for both adjacent dates at month boundaries", () => {
  const a = slot(1, yesterday, "23:50", 30);
  const b = slot(2, tomorrow, "00:15", 45);
  assert.equal(findScheduleConflict(today, "00:19", 1, [a, b]), a);
  assert.equal(findScheduleConflict(today, "00:20", 1, [a, b]), undefined);
  assert.equal(findScheduleConflict(today, "23:30", 45, [a, b]), undefined);
  assert.equal(findScheduleConflict(today, "23:30", 46, [a, b]), b);
  assert.equal(findScheduleConflict(today, "23:30", 46, [a, b], b.id), undefined);
});

test("a new slot skips short gaps and respects the selected date in local time", () => {
  const items = [slot(1, today, "10:20", 30), slot(2, today, "09:45", 20)];
  assert.equal(suggestScheduleStart(today, [], at(9, 39)), "09:40");
  assert.equal(suggestScheduleStart(today, items, at(9, 40)), "10:50");
  assert.equal(suggestScheduleStart(today, items, at(9, 40), 15), "10:05");
  assert.equal(suggestScheduleStart(tomorrow, items, at(11, 30)), "09:00");
  assert.equal(suggestScheduleStart(tomorrow, [slot(3, today, "23:30", 600)], at(17, 0)), "09:30");
});

test("late suggestions stay on the chosen date and do not overlap a next-day booking", () => {
  const early = slot(1, tomorrow, "00:20", 30);
  assert.equal(suggestScheduleStart(today, [early], at(23, 53)), "23:55");
  assert.equal(suggestScheduleStart(today, [early], at(23, 55)), "");
  assert.equal(suggestScheduleStart(today, [], at(23, 58)), "23:59");
  assert.equal(suggestScheduleStart(today, [], at(23, 59)), "");
  assert.equal(suggestScheduleStart(yesterday, [], at(9, 0)), "");
  assert.equal(suggestScheduleStart("2028-02-30", [], at(9, 0)), "");
});
