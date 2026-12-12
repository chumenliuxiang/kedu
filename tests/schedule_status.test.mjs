import { test } from "node:test";
import assert from "node:assert/strict";
import { scheduleRows, carryIntoToday } from "../src/scheduleTime.ts";

const now = new Date(2026, 9, 22, 12, 0).getTime();
function slot(start, options = {}) {
  return { date: "2026-10-22", start, durationMinutes: 30, enabled: true, started: false, ...options };
}
test("mark the next enabled slot, skipping past and disabled entries", () => {
  const rows = scheduleRows([slot("11:30"), slot("12:15", { enabled: false }), slot("13:00"), slot("15:00")], null, now);
  assert.deepEqual(rows.map(row => row.status), ["已错过", "已关闭", "待开始", "待开始"]);
  assert.deepEqual(rows.map(row => row.next), [false,false,true,false]);
  assert.deepEqual(rows.map(row => row.canToggle), [false,true,true,true]);
});
test("paused sessions retain priority and a waiting slot can expire", () => {
  const session = { id: 6, status: "away" };
  const items = [slot("11:30", { started: true, startedFocusId: 6 }), slot("12:00")];
  const rows = scheduleRows(items,session,now);
  assert.deepEqual(rows.map(row => row.status),["暂停中","等待上一轮"]);
  assert.equal(rows[0].active,true);
  assert.equal(rows[1].next,true);
  assert.equal(scheduleRows(items,session,now + 1800000)[1].status,"已错过");
  assert.equal(scheduleRows(items,null,now)[1].status,"即将开始");
});
test("retained history distinguishes an early finish from a missed slot", () => {
  const rows = scheduleRows([slot("11:20", { started: true, completionReason: "manual", completedMs: 28000 })], null, now);
  assert.ok(rows[0].done && !rows[0].canToggle);
  assert.equal(rows[0].status,"提前完成");
});
test("previous-day slots carry while active or still waiting, but not after completion", () => {
  const midnight = new Date(2026,9,23,0,0).getTime();
  const late = slot("23:50");
  assert.equal(carryIntoToday(late,null,midnight),true);
  assert.equal(carryIntoToday(late,null,midnight+1200000),false);
  assert.equal(carryIntoToday({...late,enabled:false},null,midnight),false);
  const live={...late, started:true, startedFocusId:4};
  assert.equal(carryIntoToday(live,{id:4,status:"away"},midnight+1200000),true);
  assert.equal(carryIntoToday(live,{id:4,status:"resting"},midnight),false);
  assert.equal(carryIntoToday(live,{id:5,status:"focusing"},midnight),false);
});
