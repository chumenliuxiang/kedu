use std::{
    sync::mpsc::{self, RecvTimeoutError},
    thread,
    time::{Duration, Instant},
};

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::{
    domain::{FocusNotification, RestrictionCause, RestrictionNotice, ScheduleNotification},
    focus_guard::{self, Block},
    platform, show_main_window,
    storage::Storage,
    AppState,
};

fn merge_coincident_alerts(
    schedule: &mut [ScheduleNotification],
    focus: Vec<FocusNotification>,
) -> Vec<FocusNotification> {
    focus
        .into_iter()
        .filter_map(|event| {
            if event.stage == "learning_completed" {
                if let Some(scheduled) = schedule.iter_mut().find(|s| {
                    s.stage == "schedule_end"
                        && s.session_id == Some(event.session_id)
                        && (s.occurred_at - event.occurred_at).abs() <= 1_000
                }) {
                    scheduled.notifications_enabled |= event.notifications_enabled;
                    scheduled.sound_enabled |= event.sound_enabled;
                    return None;
                }
            }
            Some(event)
        })
        .collect()
}

#[cfg(test)]
mod alert_tests {
    use super::*;
    #[test]
    fn coincident_alerts_combine_independent_sound_and_notification_channels() {
        for (schedule_notification, schedule_sound, focus_notification, focus_sound) in [
            (true, false, false, true),
            (false, true, true, false),
            (true, true, true, true),
        ] {
            let mut schedule = vec![ScheduleNotification {
                session_id: Some(3),
                stage: "schedule_end",
                label: "A".into(),
                occurred_at: 1000,
                notifications_enabled: schedule_notification,
                sound_enabled: schedule_sound,
            }];
            let focus = vec![FocusNotification {
                session_id: 3,
                stage: "learning_completed".into(),
                label: "A".into(),
                occurred_at: 1000,
                notifications_enabled: focus_notification,
                sound_enabled: focus_sound,
            }];
            assert!(merge_coincident_alerts(&mut schedule, focus).is_empty());
            assert_eq!(
                schedule[0].notifications_enabled,
                schedule_notification || focus_notification
            );
            assert_eq!(schedule[0].sound_enabled, schedule_sound || focus_sound);
        }
    }
}

/// Show once per activation/policy change. If Windows refuses focus transfer,
/// periodic policy checks must not repeatedly open or focus the main window.
#[derive(Default)]
struct GuardPresentation {
    last: Option<(isize, String, Instant)>,
    pending_activation: bool,
}
impl GuardPresentation {
    fn should_present(
        &mut self,
        window: isize,
        key: String,
        activated: bool,
        now: Instant,
    ) -> bool {
        if let Some((previous_window, previous_key, previous_at)) = &self.last {
            if *previous_window == window && previous_key == &key {
                self.pending_activation |= activated;
                if !self.pending_activation
                    || now.duration_since(*previous_at) < Duration::from_millis(750)
                {
                    return false;
                }
            }
        }
        self.pending_activation = false;
        self.last = Some((window, key, now));
        true
    }
    fn clear(&mut self) {
        self.last = None;
        self.pending_activation = false;
    }
}

#[cfg(test)]
mod guard_presentation_tests {
    use super::*;
    #[test]
    fn denied_activation_does_not_repeat_on_periodic_checks() {
        let mut gate = GuardPresentation::default();
        let now = Instant::now();
        assert!(gate.should_present(1, "focus".into(), true, now));
        assert!(!gate.should_present(1, "focus".into(), false, now + Duration::from_secs(5)));
        assert!(!gate.should_present(1, "focus".into(), false, now + Duration::from_secs(60)));
        assert!(gate.should_present(1, "focus".into(), true, now + Duration::from_secs(61)));
    }
    #[test]
    fn duplicate_events_are_throttled_without_losing_a_reactivation() {
        let mut gate = GuardPresentation::default();
        let now = Instant::now();
        assert!(gate.should_present(1, "focus".into(), true, now));
        assert!(!gate.should_present(1, "focus".into(), true, now + Duration::from_millis(100)));
        assert!(gate.should_present(1, "focus".into(), false, now + Duration::from_secs(1)));
        assert!(!gate.should_present(1, "focus".into(), false, now + Duration::from_secs(5)));
        assert!(gate.should_present(1, "quota".into(), false, now + Duration::from_secs(6)));
        gate.clear();
        assert!(gate.should_present(1, "quota".into(), false, now + Duration::from_secs(7)));
    }
}

/// The runtime advances deadlines even without a WebView. Only phase transitions
/// are emitted; the frontend renders its own display clock from backend snapshots.
pub fn start(storage: Storage, app: AppHandle, test_mode: bool) {
    // Desktop regression may opt into guarding one disposable fixture executable.
    // Every other foreground process stays untouched in isolated mode.
    let test_target = test_mode
        .then(|| {
            let directory = crate::data_location::test_data_dir().ok().flatten()?;
            let candidate = std::path::PathBuf::from(std::env::var_os("KEDU_TEST_GUARD_EXE")?);
            let candidate = candidate.canonicalize().ok()?;
            (candidate.starts_with(directory)
                && candidate.is_file()
                && candidate.extension().is_some_and(|value| value == "exe"))
            .then_some(candidate)
        })
        .flatten();
    let (sender, receiver) = mpsc::sync_channel(1);
    if !test_mode || test_target.is_some() {
        platform::watch_foreground(sender);
    }
    thread::spawn(move || {
        // Reconcile time spent asleep/exited, then discard already elapsed alerts.
        let initial = storage.latest_focus().ok().flatten();
        let _ = storage.take_focus_notifications(chrono::Utc::now().timestamp_millis());
        let _ = storage.take_schedule_notifications(chrono::Utc::now().timestamp_millis());
        let mut phase = initial.map(|session| (session.id, session.status));
        let mut last_tick = Instant::now() - Duration::from_secs(1);
        let mut next_check = Instant::now();
        let mut presentation = GuardPresentation::default();
        loop {
            let wait = next_check
                .saturating_duration_since(Instant::now())
                .clamp(Duration::from_millis(20), Duration::from_secs(1));
            let changed_window = match receiver.recv_timeout(wait) {
                Ok(()) => true,
                Err(RecvTimeoutError::Timeout) => false,
                // In isolated mode no OS hook owns the sender.
                Err(RecvTimeoutError::Disconnected) => {
                    thread::sleep(Duration::from_secs(1));
                    false
                }
            };
            // Close short website visits promptly on a foreground change. This
            // lease check does not run the statistics aggregation or create a UI.
            if let Err(error) = storage.tick_website_recording() {
                eprintln!("website recording tick failed: {error}");
            }
            let mut phase_changed = false;
            if last_tick.elapsed() >= Duration::from_secs(1) {
                last_tick = Instant::now();
                let now = chrono::Utc::now().timestamp_millis();
                match storage.tick_focus_schedule(now) {
                    Ok((current, started_schedule)) => {
                        let next = current
                            .as_ref()
                            .map(|session| (session.id, session.status.clone()));
                        if next != phase {
                            phase = next;
                            phase_changed = true;
                            if phase.as_ref().is_none_or(|(_, state)| state != "focusing") {
                                focus_guard::reset_grace();
                            }
                            let event = if started_schedule {
                                "focus-started"
                            } else {
                                "focus-updated"
                            };
                            let _ = app.emit(event, current);
                        }
                    }
                    Err(error) => eprintln!("focus clock failed: {error}"),
                }
                let mut schedule_events = match storage.take_schedule_notifications(now) {
                    Ok(events) => events,
                    Err(error) => {
                        eprintln!("schedule notification failed: {error}");
                        Vec::new()
                    }
                };
                let focus_events = match storage.take_focus_notifications(now) {
                    Ok(events) => merge_coincident_alerts(&mut schedule_events, events),
                    Err(error) => {
                        eprintln!("focus notification failed: {error}");
                        Vec::new()
                    }
                };
                if !test_mode {
                    for event in &schedule_events {
                        let title = if event.stage == "schedule_start" {
                            "日程开始"
                        } else {
                            "日程结束"
                        };
                        if event.notifications_enabled {
                            let mut notification =
                                app.notification().builder().title(title).body(&event.label);
                            if event.sound_enabled {
                                notification = notification.sound("Default");
                            }
                            let _ = notification.show();
                        } else if event.sound_enabled {
                            platform::play_focus_completion_sound();
                        }
                    }
                    for event in focus_events {
                        let title = if event.stage == "learning_completed" {
                            "专注完成"
                        } else {
                            "休息结束"
                        };
                        if event.notifications_enabled {
                            let mut notification =
                                app.notification().builder().title(title).body(event.label);
                            // On Windows the plugin omits the toast audio when
                            // sound is absent. Do not play a second separate sound.
                            if event.sound_enabled {
                                notification = notification.sound("Default");
                            }
                            let _ = notification.show();
                        } else if event.sound_enabled {
                            platform::play_focus_completion_sound();
                        }
                    }
                }
            }
            if (!test_mode || test_target.is_some())
                && (changed_window || phase_changed || Instant::now() >= next_check)
            {
                let interval = if phase.as_ref().is_some_and(|(_, state)| state == "focusing") {
                    Duration::from_secs(1)
                } else {
                    Duration::from_secs(5)
                };
                next_check = Instant::now() + interval;
                match enforce_foreground(
                    &storage,
                    &app,
                    test_target.as_deref(),
                    &mut presentation,
                    changed_window,
                ) {
                    Ok(Some(remaining)) => next_check = next_check.min(Instant::now() + remaining),
                    Ok(None) => {}
                    Err(error) => eprintln!("foreground guard failed: {error}"),
                }
            }
        }
    });
}

fn enforce_foreground(
    storage: &Storage,
    app: &AppHandle,
    test_target: Option<&std::path::Path>,
    presentation: &mut GuardPresentation,
    activated: bool,
) -> Result<Option<Duration>, String> {
    let window = platform::foreground_window_id();
    if window == 0 {
        return Ok(None);
    }
    if platform::is_essential_foreground() {
        focus_guard::reset_grace();
        presentation.clear();
        return Ok(None);
    }
    let Some(activity) = platform::foreground_activity(u64::MAX) else {
        return Ok(None);
    };
    if test_target.is_some_and(|target| {
        std::path::Path::new(&activity.process_path)
            .canonicalize()
            .ok()
            .as_deref()
            != Some(target)
    }) {
        return Ok(None);
    }
    if platform::foreground_window_id() != window {
        return Ok(None);
    }
    let mut notice = storage.restriction_for(&activity)?;
    let focus = storage.active_focus()?;
    let session_id = focus.as_ref().map(|session| session.id);
    let preferences = storage.focus_preferences()?;
    let app_blocked = notice
        .as_ref()
        .is_some_and(|notice| notice.causes.iter().any(|cause| cause.kind == "focus"));
    if !focus_guard::still_foreground(&activity, window) {
        return Ok(None);
    }
    let decision = focus_guard::evaluate(
        storage,
        &activity,
        window,
        focus.as_ref(),
        &preferences,
        app_blocked,
    )?;
    let wait = (!decision.remaining.is_zero()).then_some(decision.remaining);
    if wait.is_some() || decision.browser_can_handle || decision.block.is_none() {
        // Daily quotas are independent of the focus grace and Edge overlay.
        if let Some(notice) = notice.as_mut() {
            notice.causes.retain(|cause| cause.kind == "daily");
        }
    } else if let (Some(block), Some(focus)) = (
        decision.block.filter(|block| *block != Block::Application),
        focus,
    ) {
        let reason = match block {
            Block::UnsupportedBrowser => "此浏览器尚未支持网页限制，请使用已连接的 Edge。",
            Block::BrowserUnconfirmed => "无法确认 Edge 当前页面。请重新加载刻度扩展并刷新网页。",
            Block::Website => "Edge 扩展无法遮挡该页面。请切回允许的网页。",
            Block::Application => unreachable!(),
        };
        let notice = notice.get_or_insert_with(|| RestrictionNotice {
            app_name: activity.app_name.clone(),
            title: activity.title.clone(),
            causes: Vec::new(),
            subject_kind: "application".into(),
            subject: crate::app_identity::canonical_executable(&activity.process_path),
            focus_reason: None,
        });
        notice.focus_reason = Some(reason.into());
        notice.causes.push(RestrictionCause {
            rule_id: 0,
            rule_name: focus.label,
            kind: "focus".into(),
            used_seconds: 0,
            limit_seconds: 0,
        });
    }
    let notice = notice.filter(|notice| !notice.causes.is_empty());
    if let Some(notice) = notice {
        let guard_mode = preferences.window_guard_mode;
        // Recheck title too: a browser can change tabs without changing HWND.
        if !focus_guard::still_foreground(&activity, window) {
            return Ok(wait);
        }
        let focus_id =
            session_id.filter(|_| notice.causes.iter().any(|cause| cause.kind == "focus"));
        let key = format!(
            "{}:{}:{:?}:{guard_mode}:{focus_id:?}",
            notice.subject_kind,
            notice.subject,
            notice
                .causes
                .iter()
                .map(|cause| (cause.rule_id, cause.kind.as_str(), cause.rule_name.as_str()))
                .collect::<Vec<_>>()
        );
        if !presentation.should_present(window, key, activated, Instant::now()) {
            return Ok(wait);
        }
        let state = app.state::<AppState>();
        if let Ok(mut pending) = state.pending_restriction.lock() {
            *pending = Some((chrono::Utc::now().timestamp_millis(), notice.clone()));
        }
        if guard_mode == "minimize" {
            platform::minimize_restricted_foreground(window);
        }
        show_main_window(app);
        // The durable pending slot also covers creation before the JS listener loads.
        let _ = app.emit("restriction-triggered", notice);
    } else {
        presentation.clear();
    }
    Ok(wait)
}
