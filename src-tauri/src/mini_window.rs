use crate::{create_main_window, window_appearance, AppState};
use rusqlite::params;
use tauri::{
    window::Monitor, AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub(super) const LABEL: &str = "mini";
const WIDTH: f64 = 190.0;
const HEIGHT: f64 = 68.0;
const EDGE_MARGIN: f64 = 16.0;

#[tauri::command]
pub async fn open_mini_window(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let _transition = state.window_transition.lock().await;
    let main = app.get_webview_window("main").ok_or("主窗口未打开")?;
    let mini = match app.get_webview_window(LABEL) {
        Some(window) if window.is_visible().unwrap_or(false) => return Ok(()),
        Some(window) => window,
        None => {
            let (theme, background, initialization) = window_appearance(&app);
            WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html".into()))
                .title("刻度小窗")
                .inner_size(WIDTH, HEIGHT)
                .resizable(false)
                .minimizable(false)
                .maximizable(false)
                .decorations(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .visible(false)
                .focused(false)
                .zoom_hotkeys_enabled(false)
                .theme(theme)
                .background_color(background)
                .initialization_script(initialization)
                .build()
                .map_err(|error| error.to_string())?
        }
    };

    if let Some(position) = mini_position(&main, saved_position(&state)) {
        mini.set_position(position)
            .map_err(|error| error.to_string())?;
    }
    mini.as_ref().show().map_err(|error| error.to_string())?;
    mini.show().map_err(|error| error.to_string())?;
    if let Err(error) = main.hide() {
        let _ = hide_mini(&mini);
        return Err(error.to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn restore_main_window(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let _transition = state.window_transition.lock().await;
    let main = match app.get_webview_window("main") {
        Some(window) => window,
        None => create_main_window(&app).map_err(|error| error.to_string())?,
    };
    let mini = app.get_webview_window(LABEL);
    let position = mini.as_ref().and_then(visible_position);
    main.show().map_err(|error| error.to_string())?;
    if let Some(mini) = mini {
        hide_mini(&mini).map_err(|error| error.to_string())?;
    }
    let _ = main.unminimize();
    let _ = main.set_focus();
    remember_position(&state, position);
    Ok(())
}

pub(super) fn dismiss(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let _transition = state.window_transition.lock().await;
        if let Some(mini) = app.get_webview_window(LABEL) {
            let position = visible_position(&mini);
            let _ = hide_mini(&mini);
            remember_position(&state, position);
        }
    });
}

pub(super) fn quit(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let _transition = state.window_transition.lock().await;
        if let Some(mini) = app.get_webview_window(LABEL) {
            remember_position(&state, visible_position(&mini));
        }
        app.exit(0);
    });
}

fn hide_mini(mini: &WebviewWindow) -> tauri::Result<()> {
    // Set WebView2 visibility as well, so the page can stop polling while hidden.
    let _ = mini.as_ref().hide();
    mini.hide().or_else(|_| mini.destroy())
}

fn saved_position(state: &AppState) -> Option<PhysicalPosition<i32>> {
    let value: String = state
        .storage
        .connection()
        .ok()?
        .query_row(
            "SELECT value FROM app_settings WHERE key = 'mini_window_position'",
            [],
            |row| row.get(0),
        )
        .ok()?;
    let (x, y) = value.split_once(',')?;
    Some(PhysicalPosition::new(x.parse().ok()?, y.parse().ok()?))
}

fn visible_position(window: &WebviewWindow) -> Option<PhysicalPosition<i32>> {
    if !window.is_visible().unwrap_or(false) {
        return None;
    }
    window.outer_position().ok()
}

fn remember_position(state: &AppState, position: Option<PhysicalPosition<i32>>) {
    let Some(position) = position else {
        return;
    };
    let value = format!("{},{}", position.x, position.y);
    if let Err(error) = state.storage.connection().and_then(|connection| {
        connection
            .execute(
                "INSERT INTO app_settings (key, value) VALUES ('mini_window_position', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![value],
            )
            .map_err(|error| error.to_string())
    }) {
        eprintln!("unable to remember mini window position: {error}");
    }
}

fn mini_position(
    main: &WebviewWindow,
    saved: Option<PhysicalPosition<i32>>,
) -> Option<PhysicalPosition<i32>> {
    let monitors = main.available_monitors().unwrap_or_default();
    if let Some(position) = saved {
        if let Some(monitor) = monitors.iter().find(|monitor| contains(monitor, position)) {
            return Some(in_work_area(monitor, Some(position)));
        }
    }
    let monitor = main
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| main.primary_monitor().ok().flatten())
        .or_else(|| monitors.into_iter().next())?;
    Some(in_work_area(&monitor, None))
}

fn contains(monitor: &Monitor, position: PhysicalPosition<i32>) -> bool {
    let origin = monitor.position();
    let size = monitor.size();
    position.x >= origin.x
        && position.y >= origin.y
        && position.x < origin.x + size.width as i32
        && position.y < origin.y + size.height as i32
}

fn in_work_area(
    monitor: &Monitor,
    position: Option<PhysicalPosition<i32>>,
) -> PhysicalPosition<i32> {
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let size = LogicalSize::new(WIDTH, HEIGHT).to_physical::<i32>(scale);
    let left = area.position.x;
    let top = area.position.y;
    let right = left + (area.size.width as i32 - size.width).max(0);
    let bottom = top + (area.size.height as i32 - size.height).max(0);
    let margin = (EDGE_MARGIN * scale).round() as i32;
    let position = position.unwrap_or_else(|| PhysicalPosition::new(right - margin, top + margin));
    PhysicalPosition::new(position.x.clamp(left, right), position.y.clamp(top, bottom))
}
