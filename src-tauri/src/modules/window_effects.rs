#[tauri::command]
pub fn set_window_background_blur(
    window: tauri::WebviewWindow,
    enabled: bool,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{NSVisualEffectMaterial, NSVisualEffectState};
        let target = window.clone();
        window
            .run_on_main_thread(move || {
                // Tauri's `set_effects(None)` is a no-op on macOS, so the
                // effect view is removed explicitly before any re-apply.
                let _ = window_vibrancy::clear_vibrancy(&target);
                if enabled {
                    let _ = window_vibrancy::apply_vibrancy(
                        &target,
                        NSVisualEffectMaterial::UnderWindowBackground,
                        Some(NSVisualEffectState::FollowsWindowActiveState),
                        None,
                    );
                }
            })
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, enabled);
    Ok(())
}

/// Vertical centre of the macOS traffic lights, in points from the top of the
/// window. tao only sets their titlebar container's height, so where AppKit
/// puts the buttons inside it differs between macOS releases.
#[tauri::command]
pub async fn window_traffic_light_center(
    window: tauri::WebviewWindow,
) -> Result<Option<f64>, String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        let target = window.clone();
        window
            .run_on_main_thread(move || {
                let _ = tx.send(traffic_light_center(&target));
            })
            .map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
            .await
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Ok(None)
    }
}

#[cfg(target_os = "macos")]
fn traffic_light_center(window: &tauri::WebviewWindow) -> Option<f64> {
    use objc2_app_kit::{NSWindow, NSWindowButton};
    let ns_window: &NSWindow = unsafe { &*window.ns_window().ok()?.cast() };
    let close = ns_window.standardWindowButton(NSWindowButton::CloseButton)?;
    if close.isHidden() {
        return None;
    }
    // Window coordinates start at the bottom-left corner.
    let rect = close.convertRect_toView(close.bounds(), None);
    Some(ns_window.frame().size.height - (rect.origin.y + rect.size.height / 2.0))
}
