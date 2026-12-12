import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import * as api from "../api";
import type { AppUsage, Dashboard, FocusWorkspaceData, LimitRule, ScheduleItem, StatisticsKind, TargetCatalog, UsageInsights } from "../types";
import { ApplicationIcon, useApplicationIcons } from "../components/ApplicationIcon";
import { DurationValue } from "../components/TrendChart";
import { Meter } from "../components/charts";
import { Segmented, StatTile } from "../components/ui";
import { Icon } from "../components/Icon";
import { WorkspaceHeader } from "../components/WorkspaceHeader";
import { usePolledQuery } from "../hooks/usePolledQuery";
import { queryFocusStatistics, type FocusStatistics } from "../focusStatisticsApi";
import { CategoryBreakdown, Ranking, TargetDetail, appTarget, categoryColor, friendlyApplicationRows, friendlyExplorerTimeline, totalSeconds, useStats, type DetailTarget } from "../StatisticsPages";
import { change, clockTime, compactDuration, hourLabel, numberFormat, percent } from "../format";
import { carryIntoToday, scheduleRows } from "../scheduleTime";
import { dateKey } from "../statisticsDates";
import { chartColor, useTheme } from "../theme";
import { TodayChart } from "./TodayChart";
import { TodayDialog } from "./TodayDialog";
import "./TodayPage.css";

export type TodayPageProps = {
  dashboard: Dashboard;
  catalog: TargetCatalog;
  discoverApplications: (targets: string[]) => void;
  rules: LimitRule[];
  openRules: () => void;
  workspace: FocusWorkspaceData;
  openSchedule: () => void;
  quickFocus: ReactNode;
};

type OpenDetail = (kind: StatisticsKind, row: AppUsage) => void;
const rankKinds = [
  { value: "application", label: "应用" },
  { value: "website", label: "网站" },
  { value: "category", label: "分类" },
] satisfies { value: StatisticsKind; label: string }[];
const milliseconds = (row: AppUsage) => row.milliseconds ?? row.seconds * 1000;

function Retry({ error, reload }: { error: string; reload: () => void }) {
  return <button type="button" className="today-retry" onClick={reload} title={error}>
    <span>{error}</span>点击重试
  </button>;
}

function Comparison({ current, previous }: { current: number; previous: number }) {
  const delta = change(current, previous);
  if (delta === null) return <span className="today-delta" title="昨日同时段使用不足 5 分钟">暂无对比</span>;
  const flat = Math.abs(delta) < .0005;
  return <span className="today-delta">
    {flat ? "持平" : <b className={delta < 0 ? "fall" : "rise"}>
      <span className="visually-hidden">{delta < 0 ? "减少" : "增加"}</span>
      <Icon name="arrowUpRight" size={15} strokeWidth={2.2}/>{percent(Math.abs(delta), 1)}
    </b>}
    较昨日同时段
  </span>;
}

function TopFive({ rows, kind, total, open }: { rows: AppUsage[]; kind: StatisticsKind; total: number; open: OpenDetail }) {
  const { resolved } = useTheme();
  const visible = rows.slice(0, 5);
  const icons = useApplicationIcons(kind === "application" ? visible.map(appTarget) : []);
  if (!visible.length) return <div className="today-blank">
    <Icon name={kind === "website" ? "globe" : kind === "category" ? "tag" : "apps"} size={25}/>
    {kind === "website" ? "还没有网站记录" : "今天还没有使用记录"}
  </div>;
  const max = Math.max(1, ...visible.map(milliseconds));
  return <ol className="today-ranks">{visible.map((row, index) => {
    const ms = milliseconds(row);
    const color = kind === "category" ? categoryColor(row) : row.color;
    const share = total > 0 ? Number((ms / total * 100).toFixed(1)) : 0;
    return <li key={appTarget(row)}>
      <button className="today-rank" onClick={() => open(kind, row)} title={row.appName}>
        <span className="today-index">{index + 1}</span>
        <span className="today-name">
          {kind === "application" ? <ApplicationIcon name={row.appName} target={appTarget(row)} icons={icons}/>
            : kind === "website" ? <Icon name="globe" size={20}/>
            : <i style={{ background: chartColor(color, resolved) }}/>}
          <span>{row.appName}</span>
        </span>
        <Meter value={ms} max={max} label={row.appName} color={color}/>
        <time>{compactDuration(ms)}</time>
        <span className="today-share">{share}%</span>
      </button>
    </li>;
  })}</ol>;
}

function DayPlan({ items, session, now, open }: {
  items: ScheduleItem[]; session: FocusWorkspaceData["session"]; now: number; open: () => void;
}) {
  if (!items.length) return <button className="today-blank today-add" onClick={open}>
    <Icon name="calendar" size={24}/>今天还没有日程<span>安排日程 <Icon name="chevronRight" size={14}/></span>
  </button>;
  const events = scheduleRows(items, session, now);
  const next = events.findIndex(row => row.next);
  const current = events.findIndex(row => row.active);
  // Keep the active or next slot visible, even on days with a long history.
  const anchor = current >= 0 ? current : next >= 0 ? next : events.length;
  const start = Math.max(0, Math.min(anchor - 2, events.length - 4));
  return <div className="today-slots">
    {events.slice(start, start + 4).map(({ item, status, done }, index) => {
      const upcoming = current < 0 && start + index === next;
      const active = start + index === current;
      const duration = `${item.durationMinutes} 分钟`;
      const badge = upcoming && status === "待开始" ? "下一项" : done && item.completedMs != null
        ? compactDuration(item.completedMs) : done || status === "待开始" ? duration : status;
      return <button key={item.id} className={`today-slot ${active || upcoming ? "next" : done || status !== "待开始" ? "past" : ""}`}
        onClick={open} title={`${item.date} ${item.start} ${item.label} · 计划 ${duration} · ${status}`}>
        <i className="today-marker">{done && <Icon name="check" size={12} strokeWidth={2.6}/>}</i>
        <time>{item.start}</time><strong>{item.label}</strong><small>{badge}</small>
      </button>;
    })}
  </div>;
}

function QuotaList({ rules }: { rules: LimitRule[] }) {
  const enabled = rules.filter(rule => rule.enabled).sort((a, b) => a.remainingSeconds / Math.max(1, a.dailyLimitMinutes * 60) - b.remainingSeconds / Math.max(1, b.dailyLimitMinutes * 60));
  if (!enabled.length) return <div className="kd-empty compact"><Icon name="limits" size={24} strokeWidth={1.4}/>没有启用的每日额度</div>;
  return <ul className="kd-quota-list">{enabled.slice(0, 5).map(rule => {
    const limit = rule.dailyLimitMinutes * 60, used = Math.max(0, rule.usedSeconds), exhausted = rule.remainingSeconds <= 0;
    const tone = exhausted ? "var(--kd-danger-fill)" : rule.remainingSeconds < limit * .2 ? "var(--kd-warning-fill)" : undefined;
    return <li key={rule.id}>
      <div><strong>{rule.name}</strong><span className={exhausted ? "is-danger" : ""}>{exhausted ? "已用完" : `剩 ${compactDuration(rule.remainingSeconds * 1000)}`}</span></div>
      <Meter value={used} max={limit} color={tone} label={`${rule.name}今日用量`}/>
      <small>{compactDuration(used * 1000)} / {rule.dailyLimitMinutes} 分钟</small>
    </li>;
  })}</ul>;
}

function UsageRhythm({ data }: { data: UsageInsights }) {
  const day = data.days[0];
  return <div className="today-rhythm">
    <StatTile icon="flame" label="最长连续" value={data.longestStretch ? compactDuration(data.longestStretch.milliseconds) : "—"}
      detail={data.longestStretch ? `${clockTime(data.longestStretch.startedAt)} 开始` : undefined}/>
    <StatTile icon="switch" label="应用切换" value={numberFormat.format(data.switches)}
      detail={data.switchesPerHour ? `约 ${data.switchesPerHour.toFixed(0)} 次 / 小时` : undefined}/>
    <StatTile icon="sunrise" label="首次使用" value={day?.firstActivityAt ? clockTime(day.firstActivityAt) : "—"}
      detail={day?.lastActivityAt ? `最近活动 ${clockTime(day.lastActivityAt)}` : undefined}/>
    <StatTile icon="clock" label="高峰时段" value={data.peakHour == null ? "—" : hourLabel(data.peakHour)}/>
  </div>;
}

export function TodayPage({ dashboard, catalog, discoverApplications, rules, openRules, workspace, openSchedule, quickFocus }: TodayPageProps) {
  const { session } = workspace;
  const date = new Date(dashboard.generatedAt);
  const calendarDay = dateKey(date);
  // Schedules follow the calendar date. Usage and focus honor the configured start of day.
  const bounds = useMemo(() => {
    const end = new Date(dashboard.dayStartedAt);
    end.setDate(end.getDate() + 1);
    return { start: dashboard.dayStartedAt, end: end.getTime() };
  }, [dashboard.dayStartedAt]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [rankingKind, setRankingKind] = useState<StatisticsKind>("application");
  const [rankingPage, setRankingPage] = useState(0);
  const [chart, setChart] = useState<"hours" | "timeline">("hours");
  const [dialog, setDialog] = useState<"info" | "ranking" | null>(null);
  const [detail, setDetail] = useState<DetailTarget | null>(null);
  const { stats, state, error, reload } = useStats(bounds.start, bounds.end, "hour", refreshKey, !detail);
  const insightsQuery = useCallback(() => api.queryInsights(bounds.start, bounds.end), [bounds]);
  const poll = { enabled: !detail, refreshKey, intervalMs: 30_000 };
  const insights = usePolledQuery<UsageInsights | null>(insightsQuery, () => null, poll);
  const focusQuery = useCallback(() => queryFocusStatistics(bounds), [bounds, session?.id, session?.completedAt]);
  const focusStats = usePolledQuery<FocusStatistics | null>(focusQuery, () => null, poll);
  const scheduleQuery = useCallback(() => api.listScheduleWithPrevious(calendarDay), [calendarDay, session?.id]);
  const schedule = usePolledQuery(scheduleQuery, () => [], poll);

  useEffect(() => discoverApplications(stats.appUsage.map(appTarget)), [stats.appUsage, discoverApplications]);
  const appRows = useMemo(() => friendlyApplicationRows(stats.appUsage, catalog), [stats.appUsage, catalog]);
  const timeline = useMemo(() => friendlyExplorerTimeline(stats.timeline, catalog), [stats.timeline, catalog]);
  const rows = rankingKind === "application" ? appRows : rankingKind === "website" ? stats.siteUsage : stats.categoryUsage;
  const open = (kind: StatisticsKind, row: AppUsage) => setDetail({
    kind, target: appTarget(row), name: row.appName, color: kind === "category" ? categoryColor(row) : row.color,
  });
  if (detail) return <TargetDetail target={detail} bounds={bounds} bucket="hour"
    onBack={() => setDetail(null)} onChanged={() => setRefreshKey(value => value + 1)}/>;

  const total = totalSeconds(stats) * 1000;
  const loading = state === "loading" && !total;
  const range = focusStats.data?.range;
  const chooseRank = <Segmented value={rankingKind} label="排行类型" options={rankKinds}
    onChange={kind => { setRankingKind(kind); setRankingPage(0); }}/>;
  const current = dashboard.currentActivity;
  return <div className="today-page" data-testid="today-page">
    <WorkspaceHeader title="今日概览" date={date}/>
    <div className="today-grid">
      <section className="kd-card today-usage">
        <header className="today-head">
          <div className="today-group"><h2>有效使用时长</h2>
            <button className="today-info" aria-label="时长说明" title="时长说明、使用节奏、分类与每日额度" onClick={() => setDialog("info")}><Icon name="info" size={15}/></button>
          </div>
          <Segmented value={chart} onChange={setChart} label="用时图表" options={[{ value: "hours", label: "时段分布" }, { value: "timeline", label: "时间轴" }]}/>
        </header>
        <div className="today-total">
          <strong>{(loading || error) && !total ? "—" : <DurationValue seconds={total / 1000}/>}</strong>
          {insights.error ? <Retry {...insights}/> : insights.data && total > 0 &&
            <Comparison current={total} previous={insights.data.previousEffectiveMilliseconds}/>}
        </div>
        {error ? <Retry error={error} reload={reload}/> : loading ? <div className="today-blank">正在读取记录…</div> :
          <TodayChart mode={chart} bounds={bounds} timeline={timeline} now={dashboard.generatedAt}
            categories={stats.categoryUsage} focus={focusStats.data} onDetail={setDetail}/>}
      </section>
      {quickFocus}
      <section className="kd-card today-ranking">
        <header className="today-head">
          <div className="today-group"><h2>使用排行</h2>{chooseRank}</div>
          <button className="today-link" onClick={() => setDialog("ranking")}>查看全部<Icon name="chevronRight" size={14}/></button>
        </header>
        {error ? <Retry error={error} reload={reload}/> : loading ? <div className="today-blank">正在读取排行…</div> :
          <TopFive rows={rows} kind={rankingKind} total={total} open={open}/>}
        {rankingKind === "website" && <small className="today-site-note">网站用时已包含在浏览器内，占比按全部有效时长计算。</small>}
      </section>
      <section className="kd-card today-plan">
        <header className="today-head"><h2>今日日程</h2>
          <button className="today-link" onClick={openSchedule}>全部日程<Icon name="chevronRight" size={14}/></button>
        </header>
        {schedule.error ? <Retry {...schedule}/> : schedule.state === "loading" && !schedule.data.length ?
          <div className="today-blank">正在读取日程…</div> :
          <DayPlan items={schedule.data.filter(item => item.date === calendarDay || (item.date < calendarDay && carryIntoToday(item, session, dashboard.generatedAt)))} session={session} now={dashboard.generatedAt} open={openSchedule}/>}
        <footer className="today-foot">
          <span><Icon name="focus" size={16}/>今日专注 <b>{range ? range.milliseconds ? compactDuration(range.milliseconds) : "0分钟" : "—"}</b></span>
          {focusStats.error ? <Retry {...focusStats}/> : <span>完成 {range?.completedCount ?? "—"} 轮</span>}
        </footer>
      </section>
    </div>

    {dialog === "ranking" && <TodayDialog title="使用排行" close={() => setDialog(null)}>
      {chooseRank}
      <Ranking rows={rows} kind={rankingKind} onOpen={open} page={rankingPage} setPage={setRankingPage} pageSize={12}/>
    </TodayDialog>}
    {dialog === "info" && <TodayDialog title="时长说明" close={() => setDialog(null)}>
      <p>只统计前台有效使用，已扣除闲置和不计入统计的记录。网站用时包含在浏览器用时内。</p>
      {current && <p title={current.title}>{current.idle ? `已闲置 ${compactDuration(current.idleSeconds * 1000)}` : `正在使用 ${current.appName} · ${current.title || "无窗口标题"}`}</p>}
      {insights.data && <UsageRhythm data={insights.data}/>}
      <h3>分类分布</h3>
      <CategoryBreakdown rows={stats.categoryUsage} total={total} onOpen={row => open("category", row)}/>
      <div className="today-head"><h3>每日额度</h3><button className="today-link" onClick={openRules}>管理<Icon name="chevronRight" size={14}/></button></div>
      <QuotaList rules={rules}/>
    </TodayDialog>}
  </div>;
}
