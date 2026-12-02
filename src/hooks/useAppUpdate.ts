import { useCallback, useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Channel, invoke } from "@tauri-apps/api/core";
import { isDesktop } from "../api";

type Release = { version: string; notes?: string | null; downloaded?: boolean };

type UpdateState =
  | { phase: "idle" | "checking" | "current" }
  | { phase: "check-failed"; error: string }
  | { phase: "available" | "ready" | "installing"; release: Release; error?: string }
  | { phase: "downloading"; release: Release; percent: number | null };

const CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const LAST_CHECK = "kedu.update-check";

function recentCheck(version: string) {
  try {
    const [checkedVersion, at] = (localStorage.getItem(LAST_CHECK) ?? "").split("|");
    const elapsed = Date.now() - Number(at);
    return checkedVersion === version && elapsed >= 0 && elapsed < CHECK_INTERVAL;
  } catch {
    return false;
  }
}

function rememberCheck(version: string, available: boolean) {
  try {
    // Rediscover an offered release if the window is destroyed and reopened.
    if (available) localStorage.removeItem(LAST_CHECK);
    else localStorage.setItem(LAST_CHECK, `${version}|${Date.now()}`);
  } catch {
    // The updater still works when WebView storage is unavailable.
  }
}

export function useAppUpdate() {
  const desktop = isDesktop();
  const [version, setVersion] = useState(desktop ? "" : "预览");
  const [state, setState] = useState<UpdateState>({ phase: "idle" });
  const operation = useRef(false);
  const offered = useRef(false);
  const lastAttempt = useRef(0);

  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    void getVersion().then(value => { if (alive) setVersion(value); }).catch(() => {});
    return () => { alive = false; };
  }, [desktop]);

  const check = useCallback(async (manual: boolean) => {
    if (!desktop || operation.current || offered.current) return;
    if (!manual && (recentCheck(version) || Date.now() - lastAttempt.current < CHECK_INTERVAL)) return;
    operation.current = true;
    lastAttempt.current = Date.now();
    setState({ phase: "checking" });
    try {
      const release = await invoke<Release | null>("check_app_update");
      offered.current = release !== null;
      rememberCheck(version, offered.current);
      setState(release ? { phase: release.downloaded ? "ready" : "available", release } : { phase: "current" });
    } catch (error) {
      rememberCheck(version, false);
      setState(manual ? { phase: "check-failed", error: String(error) } : { phase: "idle" });
    } finally {
      operation.current = false;
    }
  }, [desktop, version]);

  useEffect(() => {
    if (!desktop || !version) return;
    const checkWhenVisible = () => { if (!document.hidden) void check(false); };
    const timer = window.setTimeout(checkWhenVisible, 1500);
    document.addEventListener("visibilitychange", checkWhenVisible);
    window.addEventListener("focus", checkWhenVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkWhenVisible);
      window.removeEventListener("focus", checkWhenVisible);
    };
  }, [check, desktop, version]);

  async function download() {
    if (state.phase !== "available" || operation.current) return;
    const { release } = state;
    operation.current = true;
    setState({ phase: "downloading", release, percent: null });
    try {
      const onProgress = new Channel<number | null>(value => {
        const percent = value === null ? null : Math.round(Math.max(0, Math.min(100, value)));
        setState(current => current.phase === "downloading" && current.percent !== percent ? { ...current, percent } : current);
      });
      await invoke("download_app_update", { onProgress });
      setState({ phase: "ready", release });
    } catch (error) {
      setState({ phase: "available", release, error: String(error) });
    } finally {
      operation.current = false;
    }
  }

  async function install() {
    if (state.phase !== "ready" || operation.current) return;
    const { release } = state;
    operation.current = true;
    setState({ phase: "installing", release });
    try {
      await invoke("install_app_update");
    } catch (error) {
      setState({ phase: "ready", release, error: String(error) });
      operation.current = false;
    }
  }

  return { desktop, version, state, check: () => check(true), download, install };
}

export type AppUpdate = ReturnType<typeof useAppUpdate>;
