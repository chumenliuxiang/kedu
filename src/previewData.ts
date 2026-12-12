// 展示专用。仅在浏览器 ?demo=1 下创建，所有记录只保留在本次页面的内存中。
import type { PreviewFocusHistory } from "./api";
import { dateKey } from "./statisticsDates";
import type { ActivityStatistics, ApplicationIconMap, AppUsage, FocusTask, ScheduleItem, StatisticsQuery, TimelineItem } from "./types";

const minute = 60_000;
const pad = (n: number) => String(n).padStart(2, "0");

function demoFocus(now: number, midnight: number) {
  const tasks: FocusTask[] = [
    { name: "深度工作", durationMinutes: 25 },
    { name: "阅读学习", durationMinutes: 30 },
    { name: "界面设计", durationMinutes: 45 },
    { name: "每日复盘", durationMinutes: 20 },
    { name: "自由专注", durationMinutes: 25 },
    { name: "开发刻度", durationMinutes: 50 },
  ].map((task, index) => ({
    ...task, id: index + 1, timerKind: index === 4 ? "countup" : "countdown",
    mode: index === 1 || index === 5 ? "strict" : "normal", todayCompleted: 0, todayMilliseconds: 0,
  }));

  const history: PreviewFocusHistory[] = [];
  const date = dateKey(new Date(now));
  const slots: ScheduleItem[] = [];
  const local = new Date(now);
  const current = local.getHours() * 60 + local.getMinutes();
  // Past durations stay independent of current defaults, just as when
  // a user changes a 30-minute task to 25 minutes for future rounds.
  const plan = [
    { at: 9 * 60, task: tasks[5], scheduled: true },
    { at: 10 * 60 + 19, task: tasks[0], scheduled: false, minutes: 30 },
    { at: 14 * 60, task: tasks[2], scheduled: true },
    { at: 20 * 60, task: tasks[1], scheduled: true },
    { at: 21 * 60 + 30, task: tasks[3], scheduled: true },
  ];
  for (const { at, task, scheduled, minutes } of plan) {
    const { name: label, mode, id: taskId } = task;
    const durationMinutes = minutes ?? task.durationMinutes;
    const startedAt = midnight + at * minute;
    const elapsedMilliseconds = durationMinutes * minute;
    const completedAt = startedAt + elapsedMilliseconds;
    const started = completedAt <= now;
    const startedFocusId = started ? 201 + history.length : null;
    if (startedFocusId !== null) {
      history.push({ id: startedFocusId, taskId, label, mode, startedAt, completedAt, elapsedMilliseconds,
        pauses: [], timerKind: "countdown", completionReason: "elapsed" });
      task.todayCompleted++;
      task.todayMilliseconds += elapsedMilliseconds;
    }
    if (!scheduled) continue;
    // Never put a freshly opened preview in the middle of a scheduled session.
    const startAt = !started && current >= at ? current + 15 : at;
    const start = pad(Math.floor(startAt / 60)) + ":" + pad(startAt % 60);
    slots.push({ id: 101 + slots.length, date, start, label, mode, durationMinutes, taskId,
      sourceName: "展示日程", enabled: true, started, startedFocusId });
  }
  return { tasks, history, schedules: { [date]: slots }, sampleSlots: new Set(slots.map(slot => slot.id)) };
}

export function createPreviewData(now: number) {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const categories = ["开发", "学习", "设计", "沟通", "娱乐"];
  const colors = ["#676bf0", "#60acfa", "#44c7bb", "#ffb365", "#bc9af0"];
  const logos = {
    code:'<path fill="#0877bb" d="m1.5 9.5 4-3 8.8 6.8L25 2l5 2.5v23L25 30 14.3 18.7l-8.8 6.8-4-3L9.7 16Z"/><path fill="#0098ef" d="M1.5 9.5 5.5 6.5 23 20V12L5.5 25.5l-4-3L23 2v28Z"/><path fill="#2da6f6" d="M22 2.6 24 2l6.3 3v22L24 30l-2-.6Z"/>',
    edge:'<path fill="#0c68ca" d="M1 16A15 15 0 1 0 31 16C24 28 6 22 12 13Z"/><path fill="#138bda" d="M1 16A15 15 0 0 1 25 4L17 10C6 12 5 25 16 31A15 15 0 0 1 1 16Z"/><path fill="#13c5ac" d="M1 16C4 7 16 7 19 12c4 6-4 7.5-5 4 0 6 13 9 16.6 1C33 6 21-1 13.5 1.2A15 15 0 0 0 1 16"/>',
    figma:'<rect width="32" height="32" rx="8" fill="#24242a"/><path d="M16 4h-4a4 4 0 1 0 0 8h4Z" fill="#f24e1e"/><path d="M16 4h4a4 4 0 1 1 0 8h-4Z" fill="#ff7262"/><path d="M16 12h-4a4 4 0 1 0 0 8h4Z" fill="#a259ff"/><circle cx="20" cy="16" r="4" fill="#1abcfe"/><path d="M16 20h-4a4 4 0 1 0 4 4Z" fill="#0acf83"/>',
    wechat:'<rect width="32" height="32" rx="8" fill="#0fc768"/><path fill="white" d="M8 18c-7-5-3-13 5-13 5 0 8 3 9 6-6-1-12 3-10 9l-2-.4-3 1.5Z"/><ellipse cx="21" cy="19.3" rx="7.6" ry="6.4" fill="white"/><path fill="white" d="M23 25l4 1.8-1.3-4Z"/><g fill="#0db45c"><circle cx="10" cy="11" r="1.2"/><circle cx="16" cy="11" r="1.2"/><circle cx="18.5" cy="18" r="1"/><circle cx="24" cy="18" r="1"/></g>',
    notion:'<path fill="white" stroke="#1c1c23" stroke-width="2" stroke-linejoin="round" d="m3 4 19-1 7 5v20L9 30l-6-5ZM3 4l6 5v21M9 9l20-1"/><path fill="#19191d" d="m12 12 5-.2 6 9V13l-2-.2v-1l6-.3v1l-2 .6V26l-3 .2-7-10v9l2 .4v1h-5v-1l1-.4V13.5l-1-.2Z"/>',
    music:'<rect width="32" height="32" rx="8" fill="#f54852"/><path d="M20 5C9 8 23 19 16 21c-7 2-7-10 2-10 12 0 9 18-2 16C4 26 3 12 11 9" stroke="#fff" stroke-width="2.3" fill="none"/>',
    terminal:'<rect width="32" height="32" rx="7" fill="#35374b"/><path stroke="white" fill="none" stroke-width="2.3" d="m6 9 7 7-7 7m9 0h10"/>'
  };
  const apps = [
    ["Visual Studio Code", "code.exe", 0, logos.code],
    ["Microsoft Edge", "msedge.exe", 1, logos.edge],
    ["Figma", "figma.exe", 2, logos.figma],
    ["微信", "weixin.exe", 3, logos.wechat],
    ["网易云音乐", "cloudmusic.exe", 4, logos.music],
    ["Windows Terminal", "windowsterminal.exe", 0, logos.terminal],
    ["Notion", "notion.exe", 1, logos.notion],
  ] as const;
  const icons: ApplicationIconMap = {};
  for (const [name, target, , paths] of apps) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' + paths + '</svg>';
    icons[target] = icons[name.toLowerCase()] = "data:image/svg+xml," + encodeURIComponent(svg);
  }

  // Minutes per app, starting at 07:00. Rankings, hourly bars, details and
  // website visits all derive from these same non-overlapping intervals.
  const minutes = [
    [0, 8, 0, 0, 2], [2, 10, 0, 6, 0, 10], [40, 7, 0, 5], [48, 0, 7, 2],
    [15, 8, 12, 4], [0, 0, 0, 4, 8], [0, 3, 15], [9, 0, 36, 5],
    [20, 14, 0, 0, 0, 12], [10, 15, 0, 8], [0, 0, 0, 3, 0, 0, 21],
    [0, 0, 0, 0, 9], [0, 4, 0, 2],
  ];
  const sites = ["github.com", "developer.mozilla.org", "react.dev", "docs.rs", "cn.bing.com"];
  const siteMinutes = [25, 18, 13, 8, 5];
  const timeline: TimelineItem[] = [];
  const visits: TimelineItem[] = [];
  minutes.forEach((row, index) => {
    let cursor = new Date(midnight).setHours(index + 7);
    row.forEach((duration, app) => {
      if (!duration) return;
      const [appName, target, category] = apps[app];
      const endedAt = cursor + duration * minute;
      const item: TimelineItem = { id: timeline.length + 1, appName, target, sourceKind: "application",
        title: appName, category: categories[category], color: colors[category], idle: false,
        startedAt: cursor, endedAt, milliseconds: endedAt - cursor, seconds: duration * 60 };
      timeline.push(item);
      if (target === "msedge.exe") {
        while (cursor < endedAt) {
          const site = siteMinutes.findIndex(n => n > 0);
          const span = Math.min(siteMinutes[site], (endedAt - cursor) / minute);
          const domain = sites[site];
          visits.push({ ...item, id: 1000 + visits.length, appName: domain, target: domain, title: domain,
            domain, pageKey: domain + "/", sourceKind: "website", startedAt: cursor,
            endedAt: cursor + span * minute, milliseconds: span * minute, seconds: span * 60 });
          siteMinutes[site] -= span;
          cursor += span * minute;
        }
      }
      cursor = endedAt;
    });
  });

  function details(query: StatisticsQuery): TimelineItem[] {
    const source = query.targetKind === "website" ? visits : timeline;
    return source.filter(item => (!query.target || (query.targetKind === "category" ? item.category : item.target) === query.target)
      && (!query.pageKey || item.pageKey === query.pageKey)
      && item.endedAt > query.start && item.startedAt < query.end).map(item => {
      const startedAt = Math.max(query.start, item.startedAt);
      const endedAt = Math.min(query.end, item.endedAt);
      return { ...item, startedAt, endedAt, milliseconds: endedAt - startedAt, seconds: (endedAt - startedAt) / 1000 };
    });
  }

  function statistics(query: StatisticsQuery): ActivityStatistics {
    const { start, end, bucket } = query;
    const items = details(query);
    const total = items.reduce((sum, item) => sum + item.seconds, 0);
    function usage(rows: TimelineItem[], byCategory = false) {
      const totals = new Map<string, AppUsage>();
      for (const item of rows) {
        const target = (byCategory ? item.category : item.target)!;
        const value = totals.get(target) ?? { target, appName: byCategory ? target : item.appName,
          seconds: 0, color: item.color!, percent: 0 };
        value.seconds += item.seconds;
        value.milliseconds = value.seconds * 1000;
        value.percent = total ? value.seconds / total * 100 : 0;
        totals.set(target, value);
      }
      return [...totals.values()].sort((a, b) => b.seconds - a.seconds);
    }
    const trend = [];
    for (let from = start; from < end;) {
      const next = new Date(from);
      if (bucket === "hour") next.setTime(from + 3_600_000);
      else if (bucket === "day") next.setDate(next.getDate() + 1);
      else next.setMonth(next.getMonth() + 1, 1);
      const until = Math.min(end, +next);
      const ms = items.reduce((sum, item) => sum + Math.max(0, Math.min(until, item.endedAt) - Math.max(from, item.startedAt)), 0);
      const label = bucket === "hour" ? pad(new Date(from).getHours()) + ":00" : dateKey(new Date(from));
      trend.push({ startedAt: from, endedAt: until, label, milliseconds: ms, seconds: ms / 1000 });
      from = until;
    }
    const web = query.targetKind === "website" ? items : details({ start, end, bucket, targetKind: "website" })
      .filter(() => !query.target || query.target === "msedge.exe" || query.target === "学习");
    return { start, end, effectiveSeconds: total, effectiveMilliseconds: total * 1000,
      trackedSeconds: total, trackedMilliseconds: total * 1000, recordsCount: items.length,
      appUsage: usage(items), categoryUsage: usage(items, true), siteUsage: usage(web),
      trend, trendSeries: [], timeline: items };
  }
  const today = statistics({ start: midnight, end: new Date(midnight).setDate(new Date(now).getDate() + 1), bucket: "hour" });
  return { ...demoFocus(now, midnight), today, statistics, visits, details, icons };
}

