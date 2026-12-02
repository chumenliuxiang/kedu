use std::{fs, path::PathBuf, time::Duration};

use serde::Serialize;
use tauri::{async_runtime, ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Error as UpdateError, Update, UpdaterExt};

use crate::{storage::Storage, AppState};

#[derive(Default)]
pub struct AppUpdates(async_runtime::Mutex<Option<PendingUpdate>>);

struct PendingUpdate {
    release: Update,
    installer: Option<Vec<u8>>,
}

#[derive(Serialize)]
pub struct AppUpdateInfo {
    version: String,
    notes: Option<String>,
    downloaded: bool,
}

impl PendingUpdate {
    fn info(&self) -> AppUpdateInfo {
        AppUpdateInfo {
            version: self.release.version.clone(),
            notes: self.release.body.clone(),
            downloaded: self.installer.is_some(),
        }
    }
}

fn trusted_installer_url(release: &Update) -> bool {
    let url = &release.download_url;
    let release_path = format!(
        "/chumenliuxiang/kedu/releases/download/v{}/",
        release.version
    );
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url
            .path()
            .strip_prefix(&release_path)
            .is_some_and(|asset| !asset.contains('/') && asset.ends_with("-setup.exe"))
}

#[tauri::command]
pub async fn check_app_update(
    app: AppHandle,
    state: State<'_, AppUpdates>,
) -> Result<Option<AppUpdateInfo>, String> {
    let mut pending = state
        .0
        .try_lock()
        .map_err(|_| "更新正在处理中，请稍后再试")?;
    if let Some(update) = pending.as_ref().filter(|update| update.installer.is_some()) {
        return Ok(Some(update.info()));
    }
    // Keep the endpoint, public key and version policy in the native app. The
    // WebView can neither supply a download URL nor relax signature checks.
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .version_comparator(|current, release| {
            release.version.pre.is_empty() && release.version > current
        })
        .build()
        .map_err(|error| format!("无法初始化软件更新：{error}"))?;
    let release = updater.check().await.map_err(|error| match error {
        UpdateError::ReleaseNotFound => "暂时没有可用的更新清单，请稍后再试。".into(),
        UpdateError::Reqwest(_) => "连接更新服务失败，请检查网络后重试。".into(),
        _ => format!("检查更新失败：{error}"),
    })?;
    *pending = match release {
        Some(mut release) if trusted_installer_url(&release) => {
            release.timeout = Some(Duration::from_secs(300));
            Some(PendingUpdate {
                release,
                installer: None,
            })
        }
        Some(_) => return Err("新版的下载地址无效，请稍后再试。".into()),
        None => None,
    };
    Ok(pending.as_ref().map(PendingUpdate::info))
}

#[tauri::command]
pub async fn download_app_update(
    state: State<'_, AppUpdates>,
    on_progress: Channel<Option<u8>>,
) -> Result<(), String> {
    let mut pending = state
        .0
        .try_lock()
        .map_err(|_| "更新正在处理中，请稍后再试")?;
    let update = pending.as_mut().ok_or("请先检查更新")?;
    if update.installer.is_some() {
        return Ok(());
    }
    let _ = on_progress.send(None);
    let mut received = 0_u64;
    let mut last = None;
    let installer = update
        .release
        .download(
            |chunk, total| {
                received = received.saturating_add(chunk as u64);
                let percent = total
                    .filter(|size| *size > 0)
                    .map(|size| (received.saturating_mul(100) / size).min(99) as u8);
                if percent != last {
                    let _ = on_progress.send(percent);
                    last = percent;
                }
            },
            || {},
        )
        .await
        .map_err(|error| format!("下载或验证更新失败：{error}"))?;
    update.installer = Some(installer);
    let _ = on_progress.send(Some(100));
    Ok(())
}

fn backup_before_update(storage: &Storage) -> Result<PathBuf, String> {
    let database = storage.database_path();
    let directory = database
        .parent()
        .ok_or("找不到数据目录")?
        .join("更新前备份");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let timestamp = chrono::Local::now().format("%Y%m%d-%H%M%S-%9f");
    let destination = directory.join(format!("kedu-{timestamp}.sqlite"));
    if let Err(error) = storage.backup_to(destination.clone()) {
        let _ = fs::remove_file(&destination);
        return Err(error);
    }
    Ok(destination)
}

#[tauri::command]
pub async fn install_app_update(
    state: State<'_, AppUpdates>,
    app_state: State<'_, AppState>,
) -> Result<(), String> {
    // Test instances use disposable databases. They must never run a real
    // per-user installer, which would replace the user's normal application.
    if crate::data_location::test_data_dir()?.is_some() {
        return Err("测试实例不能安装软件更新。".into());
    }
    let pending = state
        .0
        .try_lock()
        .map_err(|_| "更新正在处理中，请稍后再试")?;
    let update = pending.as_ref().ok_or("请先下载更新")?;
    let installer = update.installer.as_ref().ok_or("请先下载更新")?;
    let storage = app_state.storage.clone();
    async_runtime::spawn_blocking(move || backup_before_update(&storage))
        .await
        .map_err(|error| format!("备份任务失败：{error}"))?
        .map_err(|error| format!("更新前备份失败，安装尚未开始：{error}"))?;
    // Tauri verifies the staged bytes again and starts NSIS in update mode.
    // NSIS reopens the app after installing into its existing directory.
    update
        .release
        .install(installer)
        .map_err(|error| format!("无法启动安装：{error}"))
}
