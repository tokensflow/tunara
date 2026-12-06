//! Opens fixed system targets for Settings. The webview's opener scope only
//! allows http(s)/mailto/tel URLs, so these targets are opened natively
//! instead of widening that scope for arbitrary paths or URL schemes.
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

#[cfg(target_os = "macos")]
const PRIVACY_FILES_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Files";

/// Opens config.toml with its default app. When no app claims `.toml`, macOS
/// falls back to the default text editor so the button never dead-ends.
#[tauri::command]
pub fn open_config_file(app: AppHandle) -> Result<(), String> {
    let path = super::config::config_file_path()?;
    let path = path.to_string_lossy().into_owned();
    match app.opener().open_path(path.clone(), None::<&str>) {
        Ok(()) => Ok(()),
        Err(error) => open_as_text(&path).map_err(|_| error.to_string()),
    }
}

#[cfg(target_os = "macos")]
fn open_as_text(path: &str) -> Result<(), String> {
    let status = std::process::Command::new("/usr/bin/open")
        .args(["-t", path])
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("open -t exited with {status}"))
    }
}

#[cfg(not(target_os = "macos"))]
fn open_as_text(_path: &str) -> Result<(), String> {
    Err("no fallback editor".into())
}

#[tauri::command]
pub fn open_privacy_settings(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        app.opener()
            .open_url(PRIVACY_FILES_URL, None::<&str>)
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("privacy settings are only available on macOS".into())
    }
}
