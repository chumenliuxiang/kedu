import type { ReactNode } from "react";
import { toggleColorMode, useTheme } from "../theme";
import { Icon } from "./Icon";

export function ThemeButton() {
  const dark = useTheme().resolved === "dark";
  const label = dark ? "切换到浅色" : "切换到深色";
  return <button className="workspace-theme" type="button" aria-label={label} title={label} onClick={toggleColorMode}>
    <Icon name={dark ? "sun" : "moon"} size={18} />
  </button>;
}

export function WorkspaceHeader({ title, date = new Date(), children }: {
  title: string; date?: Date; children?: ReactNode;
}) {
  return <header className="workspace-header">
    <h1>{title}</h1>
    <span className="workspace-date">
      <Icon name="calendar" size={15} />
      {date.getMonth() + 1} 月 {date.getDate()} 日　星期{"日一二三四五六"[date.getDay()]}
    </span>
    <div className="workspace-actions">{children}<ThemeButton /></div>
  </header>;
}
