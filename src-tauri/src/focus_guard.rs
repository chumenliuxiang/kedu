//! The desktop and Edge share one monotonic grace period for the current focus.
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::{
    browser::BrowserProtectionStatus,
    domain::{ActivityIdentity, FocusPreferences, FocusState},
    platform,
    storage::Storage,
};

const PAGE_LEASE: Duration = Duration::from_millis(2300);
const CONNECTION_LEASE: Duration = Duration::from_secs(40);
const OVERLAY_TIMEOUT: Duration = Duration::from_millis(1600);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Observation {
    client_id: String,
    sequence: u64,
    observed_at: i64,
    focused: bool,
    window_id: Option<i64>,
    tab_id: Option<i64>,
    title: Option<String>,
    url: Option<String>,
    blocked_url: Option<String>,
    #[serde(default)]
    overlay_applied: bool,
}

#[derive(Clone)]
enum Page {
    AllowedSystem,
    Website(String),
    Unknown,
}

struct PageLease {
    client: String,
    window: isize,
    title: String,
    received: Instant,
    page: Page,
    protected: bool,
    observed_at: i64,
}

#[derive(Default)]
struct Grace {
    active: Option<(i64, Instant)>,
}

impl Grace {
    fn reset(&mut self) {
        self.active = None;
    }

    fn deadline(&mut self, session: i64, now: Instant, duration: Duration) -> Instant {
        let start = match self.active {
            Some((owner, start)) if owner == session => start,
            _ => {
                self.active = Some((session, now));
                now
            }
        };
        start + duration
    }
}

#[derive(Default)]
struct Runtime {
    sequence: HashMap<String, (u64, Instant)>,
    last_seen: Option<(Instant, i64)>,
    page: Option<PageLease>,
    grace: Grace,
}

fn runtime() -> &'static Mutex<Runtime> {
    static RUNTIME: OnceLock<Mutex<Runtime>> = OnceLock::new();
    RUNTIME.get_or_init(Default::default)
}

pub fn reset_grace() {
    if let Ok(mut runtime) = runtime().lock() {
        runtime.grace.reset();
    }
}

pub fn still_foreground(activity: &ActivityIdentity, expected_window: isize) -> bool {
    platform::foreground_matches(expected_window)
        && platform::foreground_activity(u64::MAX).is_some_and(|current| {
            current.process_path == activity.process_path && current.title == activity.title
        })
        && platform::foreground_matches(expected_window)
}

fn subject(activity: &ActivityIdentity) -> String {
    let identity = if activity.process_path.is_empty() {
        &activity.app_name
    } else {
        &activity.process_path
    };
    crate::app_identity::canonical_executable(identity)
}

fn other_browser(identity: &str) -> bool {
    matches!(
        identity,
        "chrome.exe"
            | "firefox.exe"
            | "quark.exe"
            | "brave.exe"
            | "opera.exe"
            | "opera_gx.exe"
            | "vivaldi.exe"
            | "chromium.exe"
            | "arc.exe"
            | "browser.exe"
            | "360chrome.exe"
            | "360se.exe"
            | "qqbrowser.exe"
            | "sogouexplorer.exe"
            | "iexplore.exe"
            | "waterfox.exe"
            | "librewolf.exe"
            | "zen.exe"
    )
}

fn page_identity(raw: &str, allow_pdf_viewer: bool) -> Page {
    let Ok(url) = Url::parse(raw) else {
        return Page::Unknown;
    };
    match url.scheme() {
        "http" | "https"
            if url.has_host() && url.username().is_empty() && url.password().is_none() =>
        {
            Page::Website(url.into())
        }
        "file" if url.host_str().is_none() && url.path().starts_with('/') => Page::AllowedSystem,
        "about" if url.path() == "blank" => Page::AllowedSystem,
        "chrome" | "edge"
            if matches!(
                url.host_str(),
                Some("newtab" | "new-tab-page" | "downloads" | "settings" | "extensions")
            ) =>
        {
            Page::AllowedSystem
        }
        "chrome" | "edge" | "chrome-extension"
            if allow_pdf_viewer
                && (matches!(url.scheme(), "chrome" | "edge") && url.host_str() == Some("pdf")
                    || url.scheme() == "chrome-extension"
                        && url.host_str() == Some("mhjfbmdgcfjbbpaeojofohoefgiehjai")) =>
        {
            url.query_pairs()
                .find(|(key, _)| matches!(key.as_ref(), "file" | "src"))
                .map_or(Page::Unknown, |(_, value)| page_identity(&value, false))
        }
        _ => Page::Unknown,
    }
}

fn title_matches(title: &str, native: &str) -> bool {
    let title = title.trim();
    !title.is_empty()
        && (title == native
            || native.strip_prefix(title).is_some_and(|rest| {
                // Edge includes an accessibility description of additional open
                // tabs in the native window title, but not in chrome.tabs.Tab.title.
                let standard_suffix = [" - ", " — ", " – "]
                    .iter()
                    .any(|separator| rest.starts_with(separator));
                let tab_count_suffix = [
                    (" 和另外 ", " 个页面"),
                    (" and ", " more page"),
                    (" 和其他 ", " 個頁面"),
                    (" 與其他 ", " 個頁面"),
                ]
                .into_iter()
                .any(|(prefix, ending)| {
                    rest.strip_prefix(prefix).is_some_and(|remainder| {
                        let count = remainder.bytes().take_while(u8::is_ascii_digit).count();
                        count > 0 && remainder[count..].starts_with(ending)
                    })
                });
                (standard_suffix || tab_count_suffix)
                    && rest.replace('\u{200b}', "").contains("Microsoft Edge")
            }))
}

fn page_current(
    page: &PageLease,
    activity: &ActivityIdentity,
    window: isize,
    now: Instant,
) -> bool {
    page.window == window
        && window != 0
        && now.saturating_duration_since(page.received) <= PAGE_LEASE
        && title_matches(&page.title, &activity.title)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Block {
    Application,
    UnsupportedBrowser,
    BrowserUnconfirmed,
    Website,
}

pub struct Decision {
    pub block: Option<Block>,
    pub remaining: Duration,
    pub browser_can_handle: bool,
}

pub fn evaluate(
    storage: &Storage,
    activity: &ActivityIdentity,
    window: isize,
    focus: Option<&FocusState>,
    preferences: &FocusPreferences,
    app_blocked: bool,
) -> Result<Decision, String> {
    let now = Instant::now();
    let mut runtime = runtime().lock().map_err(|_| "专注拦截状态不可用")?;
    let Some(focus) = focus.filter(|focus| focus.active_leave_started_at.is_none()) else {
        runtime.grace.reset();
        return Ok(Decision {
            block: None,
            remaining: Duration::ZERO,
            browser_can_handle: false,
        });
    };
    let executable = subject(activity);
    let page = runtime
        .page
        .as_ref()
        .filter(|page| page_current(page, activity, window, now));
    let block = if app_blocked {
        Some(Block::Application)
    } else if preferences.website_restriction && other_browser(&executable) {
        Some(Block::UnsupportedBrowser)
    } else if preferences.website_restriction && executable == "msedge.exe" {
        match page.map(|page| &page.page) {
            Some(Page::AllowedSystem) => None,
            Some(Page::Website(url)) => {
                if storage.focus_website_allowed(url, Utc::now().timestamp_millis())? {
                    None
                } else {
                    Some(Block::Website)
                }
            }
            Some(Page::Unknown) | None => Some(Block::BrowserUnconfirmed),
        }
    } else {
        None
    };
    let protected = page.is_some_and(|page| page.protected);
    let Some(kind) = block else {
        runtime.grace.reset();
        return Ok(Decision {
            block: None,
            remaining: Duration::ZERO,
            browser_can_handle: false,
        });
    };
    let until = runtime.grace.deadline(
        focus.id,
        now,
        Duration::from_secs(preferences.restriction_grace_seconds.into()),
    );
    Ok(Decision {
        block,
        remaining: until.saturating_duration_since(now),
        browser_can_handle: kind == Block::Website && (protected || now < until + OVERLAY_TIMEOUT),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserDecision {
    state: &'static str,
    remaining_ms: u64,
    task: Option<String>,
}

fn response(
    state: &'static str,
    remaining: Duration,
    focus: Option<&FocusState>,
) -> BrowserDecision {
    BrowserDecision {
        state,
        remaining_ms: remaining.as_millis() as u64,
        task: focus.map(|focus| focus.label.clone()),
    }
}

pub fn observe(
    storage: &Storage,
    origin: &str,
    input: Observation,
) -> Result<BrowserDecision, String> {
    let seen = Instant::now();
    let timestamp = Utc::now().timestamp_millis();
    if input.client_id.is_empty()
        || input.client_id.len() > 100
        || input.observed_at.abs_diff(timestamp) > 3000
    {
        return Ok(response("unknown", Duration::ZERO, None));
    }
    let window = platform::foreground_window_id();
    let activity = platform::foreground_activity(u64::MAX);
    let edge = activity
        .as_ref()
        .filter(|activity| subject(activity) == "msedge.exe");
    let client = format!("{origin}/{}", input.client_id);
    let mut state = runtime().lock().map_err(|_| "专注拦截状态不可用")?;
    state
        .sequence
        .retain(|_, (_, at)| seen.saturating_duration_since(*at) < CONNECTION_LEASE);
    if state
        .sequence
        .get(&client)
        .is_some_and(|(sequence, _)| *sequence >= input.sequence)
        || (!state.sequence.contains_key(&client) && state.sequence.len() >= 64)
    {
        return Ok(response("unknown", Duration::ZERO, None));
    }
    state
        .sequence
        .insert(client.clone(), (input.sequence, seen));
    state.last_seen = Some((seen, timestamp));
    if !input.focused {
        if state
            .page
            .as_ref()
            .is_some_and(|page| page.client == client && page.observed_at <= input.observed_at)
        {
            state.page = None;
        }
        return Ok(response("inactive", Duration::ZERO, None));
    }
    let (Some(activity), Some(_tab), Some(raw), Some(title)) = (
        edge,
        input.window_id.zip(input.tab_id),
        input.url.as_deref(),
        input.title,
    ) else {
        return Ok(response("unknown", Duration::ZERO, None));
    };
    if state
        .page
        .as_ref()
        .is_some_and(|page| page.observed_at > input.observed_at)
    {
        return Ok(response("unknown", Duration::ZERO, None));
    }
    if raw.len() > 8192
        || title.len() > 4096
        || !platform::foreground_matches(window)
        || !title_matches(&title, &activity.title)
    {
        // A newly active tab that cannot be confirmed must not inherit a prior lease.
        if state
            .page
            .as_ref()
            .is_some_and(|page| page.client == client && page.window == window)
        {
            state.page = None;
        }
        return Ok(response("unknown", Duration::ZERO, None));
    }
    let fallback = raw == format!("{origin}/focus-blocked.html");
    let page = match (fallback, input.blocked_url.as_deref()) {
        (true, Some(original)) if original.len() <= 8192 => page_identity(original, true),
        // The browser may remember this extension page across a restart, while
        // its session-only restore address no longer exists.
        (true, _) => Page::AllowedSystem,
        _ => page_identity(raw, true),
    };
    state.page = Some(PageLease {
        client,
        window,
        title,
        received: seen,
        page,
        observed_at: input.observed_at,
        protected: fallback || input.overlay_applied,
    });
    drop(state);
    let focus = storage.active_focus()?;
    let preferences = storage.focus_preferences()?;
    let app_blocked = preferences.application_restriction
        && !storage.focus_allowed("application", "msedge.exe", timestamp)?;
    if !still_foreground(activity, window) {
        return Ok(response("unknown", Duration::ZERO, None));
    }
    let decision = evaluate(
        storage,
        activity,
        window,
        focus.as_ref(),
        &preferences,
        app_blocked,
    )?;
    let status = match decision.block {
        None if focus.is_none() || !preferences.website_restriction => "inactive",
        None => "allowed",
        Some(Block::Website) if decision.remaining.is_zero() => "blocked",
        Some(Block::Website) => "grace",
        Some(_) => "desktop",
    };
    Ok(response(status, decision.remaining, focus.as_ref()))
}

pub fn status() -> BrowserProtectionStatus {
    let activity = platform::foreground_activity(u64::MAX);
    let window = platform::foreground_window_id();
    let now = Instant::now();
    let runtime = runtime().lock().ok();
    let last_seen = runtime.as_ref().and_then(|runtime| runtime.last_seen);
    let extension_online =
        last_seen.is_some_and(|(at, _)| now.saturating_duration_since(at) <= CONNECTION_LEASE);
    let page = runtime
        .as_ref()
        .and_then(|runtime| runtime.page.as_ref())
        .filter(|page| {
            activity.as_ref().is_some_and(|activity| {
                subject(activity) == "msedge.exe" && page_current(page, activity, window, now)
            })
        });
    let page_confirmed = page.is_some_and(|page| !matches!(page.page, Page::Unknown));
    let (state, message) = if !extension_online {
        (
            "offline",
            "网页限制未就绪。请重新加载 Edge 中的刻度扩展，并刷新网页。",
        )
    } else if page_confirmed {
        ("protected", "Edge 网页限制已就绪")
    } else if activity
        .as_ref()
        .is_some_and(|activity| subject(activity) == "msedge.exe")
    {
        ("unconfirmed", "当前 Edge 页面尚未确认")
    } else {
        ("inactive", "新版 Edge 扩展已连接")
    };
    BrowserProtectionStatus {
        extension_online,
        page_confirmed,
        state: state.into(),
        message: message.into(),
        domain: page.and_then(|page| match &page.page {
            Page::Website(url) => Url::parse(url)
                .ok()
                .and_then(|url| url.host_str().map(str::to_owned)),
            _ => None,
        }),
        last_seen_at: last_seen.map(|(_, at)| at),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_and_web_share_deadline_and_pause_clears_it() {
        let directory = std::env::temp_dir().join(format!(
            "kedu-guard-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let storage = Storage::new(directory.join("guard.sqlite")).unwrap();
        let focus = storage
            .start_focus("测试专注".into(), 25, "normal".into())
            .unwrap();
        let preferences = FocusPreferences::default();
        let activity = |name: &str, title: &str| ActivityIdentity {
            app_name: name.into(),
            process_path: format!(r"C:\Test\{name}.exe"),
            title: title.into(),
            idle: false,
            idle_seconds: 0,
            idle_exempt: false,
        };
        let app = activity("example", "测试应用");
        let edge = activity("msedge", "课程 - Microsoft Edge");
        let chrome = activity("chrome", "测试浏览器");

        let first = evaluate(&storage, &app, 1, Some(&focus), &preferences, true).unwrap();
        assert_eq!(first.block, Some(Block::Application));
        assert!(first.remaining > Duration::from_secs(2));
        {
            let now = Instant::now();
            let mut state = runtime().lock().unwrap();
            state.grace.active = Some((focus.id, now - Duration::from_secs(2)));
            state.page = Some(PageLease {
                client: "test".into(),
                window: 2,
                title: "课程".into(),
                received: now,
                page: Page::Website("https://example.test/course".into()),
                protected: false,
                observed_at: Utc::now().timestamp_millis(),
            });
        }
        let denied_web = evaluate(&storage, &edge, 2, Some(&focus), &preferences, false).unwrap();
        assert_eq!(denied_web.block, Some(Block::Website));
        assert!(denied_web.remaining <= Duration::from_secs(1));
        assert!(denied_web.browser_can_handle);
        let unknown = evaluate(&storage, &edge, 3, Some(&focus), &preferences, false).unwrap();
        assert_eq!(unknown.block, Some(Block::BrowserUnconfirmed));
        assert_eq!(
            evaluate(&storage, &chrome, 4, Some(&focus), &preferences, false)
                .unwrap()
                .block,
            Some(Block::UnsupportedBrowser)
        );

        let paused = storage.pause_focus(focus.id).unwrap();
        assert_eq!(
            evaluate(&storage, &edge, 2, Some(&paused), &preferences, false)
                .unwrap()
                .block,
            None
        );
        assert!(runtime().lock().unwrap().grace.active.is_none());
        runtime().lock().unwrap().page = None;
        drop(storage);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn one_grace_deadline_carries_across_targets_until_allowed_or_new_session() {
        let mut grace = Grace::default();
        let at = Instant::now();
        let duration = Duration::from_secs(3);
        assert_eq!(grace.deadline(1, at, duration), at + duration);
        assert_eq!(
            grace.deadline(1, at + Duration::from_secs(2), duration),
            at + duration
        );
        grace.reset();
        assert_eq!(
            grace.deadline(1, at + duration, duration),
            at + 2 * duration
        );
        assert_eq!(
            grace.deadline(2, at + 2 * duration, duration),
            at + 3 * duration
        );
    }

    #[test]
    fn only_identifiable_system_pages_and_local_files_get_special_allowance() {
        for allowed in [
            "edge://newtab/",
            "edge://extensions/",
            "file:///C:/Study/notes.pdf",
        ] {
            assert!(matches!(page_identity(allowed, true), Page::AllowedSystem));
        }
        for unknown in [
            "chrome-extension://abc/index.html",
            "edge://pdf/",
            "file://remote/notes.pdf",
            "data:text/html,example",
            "https://user:password@example.com/",
        ] {
            assert!(matches!(page_identity(unknown, true), Page::Unknown));
        }
        assert!(
            matches!(page_identity("edge://pdf/?src=https%3A%2F%2Fexample.com%2Fbook.pdf", true), Page::Website(url) if url=="https://example.com/book.pdf")
        );
        assert!(title_matches("A", "A - Personal - Microsoft Edge"));
        assert!(title_matches(
            "课程",
            "课程 和另外 2 个页面 - 个人 - Microsoft\u{200b} Edge"
        ));
        assert!(title_matches(
            "Course",
            "Course and 2 more pages - Personal - Microsoft Edge"
        ));
        assert!(!title_matches(
            "Course",
            "Course and more resources - Microsoft Edge"
        ));
        assert!(!title_matches("A", "A - unrelated title"));
    }
}
