//! Localized macOS menu bar.
//!
//! Tauri's default menu hard-codes English submenu titles and lets AppKit
//! pick item titles, so a Chinese UI still showed `File / Edit / View /
//! Window / Help`. This rebuilds the same structure with titles in the UI
//! language; the frontend calls `set_app_menu_language` whenever the
//! resolved language changes.

use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime};

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct MenuLabels {
    pub about: &'static str,
    pub services: &'static str,
    pub hide: &'static str,
    pub hide_others: &'static str,
    pub show_all: &'static str,
    pub quit: &'static str,
    pub file: &'static str,
    pub close_window: &'static str,
    pub edit: &'static str,
    pub undo: &'static str,
    pub redo: &'static str,
    pub cut: &'static str,
    pub copy: &'static str,
    pub paste: &'static str,
    pub select_all: &'static str,
    pub view: &'static str,
    pub fullscreen: &'static str,
    pub window: &'static str,
    pub minimize: &'static str,
    pub zoom: &'static str,
    pub help: &'static str,
}

/// Labels follow the titles macOS itself uses in each language.
pub(crate) fn menu_labels(language: &str) -> MenuLabels {
    if language.to_ascii_lowercase().starts_with("zh") {
        MenuLabels {
            about: "关于 Tunara",
            services: "服务",
            hide: "隐藏 Tunara",
            hide_others: "隐藏其他",
            show_all: "全部显示",
            quit: "退出 Tunara",
            file: "文件",
            close_window: "关闭窗口",
            edit: "编辑",
            undo: "撤销",
            redo: "重做",
            cut: "剪切",
            copy: "拷贝",
            paste: "粘贴",
            select_all: "全选",
            view: "显示",
            fullscreen: "进入全屏幕",
            window: "窗口",
            minimize: "最小化",
            zoom: "缩放",
            help: "帮助",
        }
    } else {
        MenuLabels {
            about: "About Tunara",
            services: "Services",
            hide: "Hide Tunara",
            hide_others: "Hide Others",
            show_all: "Show All",
            quit: "Quit Tunara",
            file: "File",
            close_window: "Close Window",
            edit: "Edit",
            undo: "Undo",
            redo: "Redo",
            cut: "Cut",
            copy: "Copy",
            paste: "Paste",
            select_all: "Select All",
            view: "View",
            fullscreen: "Enter Full Screen",
            window: "Window",
            minimize: "Minimize",
            zoom: "Zoom",
            help: "Help",
        }
    }
}

/// Same items as `Menu::default`, with every title localized.
fn build_menu<R: Runtime>(app: &AppHandle<R>, labels: &MenuLabels) -> tauri::Result<Menu<R>> {
    let pkg = app.package_info();
    let about = AboutMetadata {
        name: Some(pkg.name.clone()),
        version: Some(pkg.version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        ..Default::default()
    };
    let separator = || PredefinedMenuItem::separator(app);
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                pkg.name.clone(),
                true,
                &[
                    &PredefinedMenuItem::about(app, Some(labels.about), Some(about))?,
                    &separator()?,
                    &PredefinedMenuItem::services(app, Some(labels.services))?,
                    &separator()?,
                    &PredefinedMenuItem::hide(app, Some(labels.hide))?,
                    &PredefinedMenuItem::hide_others(app, Some(labels.hide_others))?,
                    &PredefinedMenuItem::show_all(app, Some(labels.show_all))?,
                    &separator()?,
                    &PredefinedMenuItem::quit(app, Some(labels.quit))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                labels.file,
                true,
                &[&PredefinedMenuItem::close_window(
                    app,
                    Some(labels.close_window),
                )?],
            )?,
            &Submenu::with_items(
                app,
                labels.edit,
                true,
                &[
                    &PredefinedMenuItem::undo(app, Some(labels.undo))?,
                    &PredefinedMenuItem::redo(app, Some(labels.redo))?,
                    &separator()?,
                    &PredefinedMenuItem::cut(app, Some(labels.cut))?,
                    &PredefinedMenuItem::copy(app, Some(labels.copy))?,
                    &PredefinedMenuItem::paste(app, Some(labels.paste))?,
                    &PredefinedMenuItem::select_all(app, Some(labels.select_all))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                labels.view,
                true,
                &[&PredefinedMenuItem::fullscreen(
                    app,
                    Some(labels.fullscreen),
                )?],
            )?,
            &Submenu::with_id_and_items(
                app,
                tauri::menu::WINDOW_SUBMENU_ID,
                labels.window,
                true,
                &[
                    &PredefinedMenuItem::minimize(app, Some(labels.minimize))?,
                    &PredefinedMenuItem::maximize(app, Some(labels.zoom))?,
                    &separator()?,
                    &PredefinedMenuItem::close_window(app, Some(labels.close_window))?,
                ],
            )?,
            &Submenu::with_id_and_items(app, tauri::menu::HELP_SUBMENU_ID, labels.help, true, &[])?,
        ],
    )
}

/// Rebuild the menu bar in `language` (a resolved UI language such as
/// `zh-CN` or `en`). Only macOS shows an app menu bar; elsewhere this is a no-op.
#[tauri::command]
pub fn set_app_menu_language<R: Runtime>(
    app: AppHandle<R>,
    language: String,
) -> Result<(), String> {
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    let menu = build_menu(&app, &menu_labels(&language)).map_err(|error| error.to_string())?;
    app.set_menu(menu)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::menu_labels;

    #[test]
    fn chinese_ui_gets_chinese_menu_titles() {
        let zh = menu_labels("zh-CN");
        assert_eq!(
            [zh.file, zh.edit, zh.view, zh.window, zh.help],
            ["文件", "编辑", "显示", "窗口", "帮助"]
        );
        assert_eq!((zh.copy, zh.quit), ("拷贝", "退出 Tunara"));
        let en = menu_labels("en");
        assert_eq!(
            [en.file, en.edit, en.view, en.window, en.help],
            ["File", "Edit", "View", "Window", "Help"]
        );
        assert_eq!(menu_labels("EN-us"), en);
    }
}
