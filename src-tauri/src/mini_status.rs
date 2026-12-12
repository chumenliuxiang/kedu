use tauri::State;

use crate::{domain::MiniStatus, AppState};

#[tauri::command]
pub(crate) async fn get_mini_status(state: State<'_, AppState>) -> Result<MiniStatus, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        storage.mini_status_at(chrono::Utc::now().timestamp_millis())
    })
    .await
    .map_err(|error| error.to_string())?
}
