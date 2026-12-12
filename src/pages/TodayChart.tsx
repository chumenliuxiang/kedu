import { useCallback, useMemo, useState } from "react";
import { InteractiveTimeline } from "../components/InteractiveTimeline";
import { Icon } from "../components/Icon";
import { clockTime, compactDuration } from "../format";
import { listFocusRecords, type FocusRecord, type FocusStatistics } from "../focusStatisticsApi";
import { usePolledQuery } from "../hooks/usePolledQuery";
import { appTarget, categoryColor, UNCLASSIFIED_COLOR, type DetailTarget } from "../StatisticsPages";
import { chartColor, useTheme } from "../theme";
import type { AppUsage, TimelineItem } from "../types";
import { TodayDialog } from "./TodayDialog";

type Bounds = { start: number; end: number };
type ChartProps = {
  mode: "hours" | "timeline";
  bounds: Bounds;
  now: number;
  categories: AppUsage[];
  timeline: TimelineItem[];
  focus: FocusStatistics | null;
  onDetail: (detail: DetailTarget) => void;
};

const HOUR = 3_600_000;
// Empty category names are normalized to 未分类, so this cannot collide with a user category.
const FOLDED = "";

function hourlyData(items: TimelineItem[], categories: AppUsage[], { start, end }: Bounds) {
  // Split at actual hour boundaries so records crossing hours (and DST days) add up.
  const buckets = Array.from({ length: Math.ceil((end - start) / HOUR) }, () => new Map<string, number>());
  const order = categories.slice(0, 6).map(row => row.appName);
  const colors = new Map(categories.map(row => [row.appName, categoryColor(row)]));
  const used = new Set<string>();
  for (const item of items) {
    if (item.idle) continue;
    const name = item.category || "未分类";
    if (!order.includes(name) && order.length < 6) order.push(name);
    for (let cursor = Math.max(item.startedAt, start); cursor < Math.min(end, item.endedAt);) {
      const index = Math.floor((cursor - start) / HOUR);
      const until = Math.min(end, item.endedAt, start + (index + 1) * HOUR);
      const bucket = buckets[index];
      bucket.set(name, (bucket.get(name) ?? 0) + until - cursor);
      used.add(order.includes(name) ? name : FOLDED);
      cursor = until;
    }
  }
  const legend = [...order, FOLDED].filter(key => used.has(key)).map(key => ({
    key, name: key === FOLDED ? (order.includes("其他") ? "其余分类" : "其他") : key,
    color: key === FOLDED ? "#a7adc0" : colors.get(key) ?? UNCLASSIFIED_COLOR,
  }));
  const hours = buckets.map((bucket, index) => {
    const from = start + index * HOUR;
    const label = clockTime(from);
    const title = `${label} – ${clockTime(Math.min(from + HOUR, end))}`;
    const details = [...bucket].sort((a, b) => b[1] - a[1]);
    const folded = details.reduce((n, [name, ms]) => order.includes(name) ? n : n + ms, 0);
    const segments = legend.map(row => ({ ...row, ms: row.key === FOLDED ? folded : bucket.get(row.key) ?? 0 })).filter(row => row.ms);
    return { from, label, title, segments, details, ms: segments.reduce((n, item) => n + item.ms, 0) };
  });
  return { hours, legend };
}

function Hours({ timeline, categories, bounds, now, onDetail }: ChartProps) {
  const { resolved } = useTheme();
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [opened, setOpened] = useState<number | null>(null);
  const { hours, legend } = useMemo(() => hourlyData(timeline, categories, bounds), [timeline, categories, bounds]);
  const active = legend.some(row => row.key === selected) ? selected : null;
  const tip = hover === null ? null : hours[hover];
  const hourDetails = opened === null ? null : hours[opened];
  const dim = (key: string) => active !== null && active !== key;
  const summary = (hour: typeof hours[number]) => hour.ms ? compactDuration(hour.ms) : hour.from > now ? "尚未到达" : "暂无记录";
  if (!legend.length) return <div className="today-blank">今天还没有有效使用记录</div>;
  return <>
    <div className="today-plot" role="group" aria-label="每小时有效使用" onPointerLeave={() => setHover(null)}>
      {[60, 40, 20, 0].map(n => <div key={n} className="today-guide" style={{ bottom: `${n / 60 * 100}%` }} aria-hidden="true">
        <span>{n}{n === 60 ? "分" : ""}</span>
      </div>)}
      {hours.map((hour, i) => <button key={hour.from} className="today-stick"
        aria-label={`${hour.title}，${summary(hour)}`} onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)}
        onBlur={() => setHover(null)} onClick={() => setOpened(i)} onKeyDown={e => { if (e.key === "Escape") setHover(null); }}>
        {hour.segments.map(segment => <i key={segment.key} className={dim(segment.key) ? "dim" : ""}
          style={{ height: `${segment.ms / HOUR * 100}%`, background: chartColor(segment.color, resolved) }}/>)}
        {i % 3 === 0 && <span>{hour.label}</span>}
      </button>)}
      {tip && hover !== null && <div role="status" className="kd-chart-tip today-tooltip"
        style={hover < hours.length / 2
          ? { left: `${(hover + 1) / hours.length * 100}%` }
          : { right: `${(hours.length - hover) / hours.length * 100}%` }}>
        <strong>{tip.title}</strong>
        <b>{summary(tip)}</b>
        {tip.segments.map(row => <span key={row.key}>
          <i style={{ background: chartColor(row.color, resolved) }}/><span>{row.name}</span><em>{compactDuration(row.ms)}</em>
        </span>)}
      </div>}
    </div>
    <div className="today-legend">{legend.map(row =>
      <button key={row.key} className={dim(row.key) ? "today-key dim" : "today-key"} aria-pressed={active === row.key}
        onClick={() => setSelected(row.key === active ? null : row.key)} title={row.name}>
        <i style={{ background: chartColor(row.color, resolved) }}/><span>{row.name}</span>
      </button>)}
    </div>
    {hourDetails && <TodayDialog title={hourDetails.title} close={() => setOpened(null)}>
      <p>{hourDetails.ms ? "有效使用 " : ""}{summary(hourDetails)}</p>
      {hourDetails.details.map(([name, ms]) => {
        const row = categories.find(item => item.appName === name);
        const color = row ? categoryColor(row) : UNCLASSIFIED_COLOR;
        return <button className="today-hour-detail" key={name} disabled={!row} title={row ? `查看「${name}」全天记录` : name}
          onClick={() => row && onDetail({ kind: "category", name, color, target: appTarget(row) })}>
          <i style={{ background: chartColor(color, resolved) }}/><span>{name}</span><time>{compactDuration(ms)}</time>
          {row && <Icon name="chevronRight" size={14}/>}
        </button>;
      })}
    </TodayDialog>}
  </>;
}

function FocusTrack({ records, start, end }: Bounds & { records: FocusRecord[] }) {
  const [opened, setOpened] = useState<FocusRecord | null>(null);
  const visible = records.filter(row => row.completedAt > start && row.startedAt < end);
  return <div className="today-focus-track">
    <h3>已完成专注</h3>
    <div className="today-focus-lane">
      {!visible.length && <small>此时段暂无已完成的专注</small>}
      {visible.map(row => {
        // The bar spans the session. Only actual learning time is included in the total.
        const from = Math.max(start, row.startedAt);
        const to = Math.min(end, row.completedAt);
        const text = `${row.label} · ${clockTime(row.startedAt)}–${clockTime(row.completedAt)} · 专注 ${compactDuration(row.milliseconds)}${row.pauseMilliseconds ? ` · 暂停 ${compactDuration(row.pauseMilliseconds)}` : ""}`;
        return <button className="today-session" key={row.id} title={text} aria-label={text} onClick={() => setOpened(row)}
          style={{ left: `${(from - start) / (end - start) * 100}%`, width: `${(to - from) / (end - start) * 100}%` }}/>;
      })}
    </div>
    {opened && <TodayDialog title="已完成专注" close={() => setOpened(null)}>
      <p>{opened.label} · {clockTime(opened.startedAt)} – {clockTime(opened.completedAt)}</p>
      <p>专注 {compactDuration(opened.milliseconds)} · 暂停 {compactDuration(opened.pauseMilliseconds)}</p>
    </TodayDialog>}
  </div>;
}

function DayTimeline({ bounds, timeline, focus, onDetail }: Pick<ChartProps, "bounds" | "timeline" | "focus" | "onDetail">) {
  const records = focus?.records;
  // The summary includes only the first page. Fetch extra pages only in the timeline view.
  const loadMore = useCallback(async () => {
    const extra: FocusRecord[] = [];
    if (records) {
      let offset = records.items.length;
      while (offset < records.total) {
        const page = await listFocusRecords({ ...bounds, offset, limit: 100 });
        if (!page.items.length) break;
        extra.push(...page.items);
        offset += page.items.length;
      }
    }
    return extra;
  }, [bounds, records]);
  const needsMore = !!records && records.items.length < records.total;
  const extra = usePolledQuery(loadMore, () => [], { enabled: needsMore });
  const all = useMemo(() => {
    if (!records) return [];
    if (!needsMore) return records.items;
    // A newly completed session can move the page boundary during a refresh.
    return [...new Map([...records.items, ...extra.data].map(row => [row.id, row])).values()];
  }, [records, needsMore, extra.data]);
  return <InteractiveTimeline items={timeline} start={bounds.start} end={bounds.end} compact
    onSelect={item => { if (!item.idle) onDetail({
      kind: item.sourceKind === "website" ? "website" : "application", target: item.target || item.appName,
      name: item.appName, color: item.color || "var(--kd-accent)", source: item,
    }); }}
    renderTrack={(start, end) => extra.error && needsMore ?
      <button className="today-retry" onClick={extra.reload} title={extra.error}>更多专注记录加载失败，点击重试</button> :
      <FocusTrack start={start} end={end} records={all}/>}/>;
}

export function TodayChart(props: ChartProps) {
  return props.mode === "hours" ? <Hours {...props}/> : <DayTimeline {...props}/>;
}
