import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useUIStore, EXTERNAL_EDITORS, EDITOR_LABELS, type ExternalEditor } from "@/state/ui";
import { useT, LANGUAGES, type Language } from "@/modules/i18n";
import type { KeybindingAction } from "@/modules/config/keybindings";
import { FileIcon } from "../../icons";
import { formatShortcut } from "../../formatShortcut";
import { DefaultFolderSetting } from "./DefaultFolderSetting";
import { PrivacySetting } from "./AccessibilitySettings";
import { ShortcutRecorder } from "./ShortcutRecorder";
import { SECTION_LABEL, Segmented, ToggleRow } from "./controls";

/** Shortcuts the recorder does not cover, listed for reference only. */
const REFERENCE_SHORTCUTS: ReadonlyArray<{ action: KeybindingAction | "splitZoom"; labelKey: string; fixed?: string }> = [
  { action: "splitZoom", labelKey: "palette.cmd.split_zoom", fixed: "Mod+Shift+Enter" },
  { action: "focusSplitLeft", labelKey: "palette.cmd.focus_pane_left" },
  { action: "focusSplitRight", labelKey: "palette.cmd.focus_pane_right" },
  { action: "focusSplitUp", labelKey: "palette.cmd.focus_pane_up" },
  { action: "focusSplitDown", labelKey: "palette.cmd.focus_pane_down" },
  { action: "fontSizeUp", labelKey: "palette.cmd.font_size_up" },
  { action: "fontSizeDown", labelKey: "palette.cmd.font_size_down" },
  { action: "fontSizeReset", labelKey: "palette.cmd.font_size_reset" },
];

/** General: language, default folder, editor, notifications, shortcuts, privacy. */
export function GeneralSettings() {
  const t = useT();
  const language = useUIStore((s) => s.language);
  const setLanguage = useUIStore((s) => s.setLanguage);
  const externalEditor = useUIStore((s) => s.externalEditor);
  const setExternalEditor = useUIStore((s) => s.setExternalEditor);
  const bellNotification = useUIStore((s) => s.bellNotification);
  const setBellNotification = useUIStore((s) => s.setBellNotification);
  const keybindings = useUIStore((s) => s.keybindings);
  const configPath = useUIStore((s) => s.configPath);
  const configError = useUIStore((s) => s.configError);
  const [openConfigError, setOpenConfigError] = useState(false);

  return (
    <div className="settings-general">
      <div className="settings-block">
        <div style={SECTION_LABEL}>{t("settings.appearance.language")}</div>
        <Segmented
          ariaLabel={t("settings.appearance.language")}
          options={LANGUAGES.map((lang: Language) => ({
            id: lang,
            label: lang === "system" ? t("settings.appearance.language.system") : lang === "zh-CN" ? t("settings.appearance.language.zh_cn") : t("settings.appearance.language.en"),
          }))}
          value={language}
          onChange={setLanguage}
        />
      </div>
      <DefaultFolderSetting />
      <div className="settings-block">
        <div style={SECTION_LABEL}>{t("settings.appearance.external_editor")}</div>
        <Segmented
          ariaLabel={t("settings.appearance.external_editor")}
          options={EXTERNAL_EDITORS.map((editor: ExternalEditor) => ({ id: editor, label: EDITOR_LABELS[editor] }))}
          value={externalEditor}
          onChange={setExternalEditor}
        />
      </div>
      <ToggleRow label={t("settings.appearance.bell_notification")} hint={t("settings.appearance.bell_notification.hint")} checked={bellNotification} onChange={setBellNotification} />

      <section className="settings-block" aria-labelledby="settings-shortcuts-title">
        <div className="settings-shortcuts-head">
          <div>
            <h3 id="settings-shortcuts-title" className="settings-layout-label">{t("settings.everyday.shortcuts")}</h3>
            <p className="settings-layout-hint">{t("settings.shortcuts.record_hint")}</p>
          </div>
          <button
            type="button"
            disabled={!configPath}
            title={configPath || undefined}
            onClick={async () => {
              if (!configPath) return;
              setOpenConfigError(false);
              try {
                await invoke("open_config_file");
              } catch {
                setOpenConfigError(true);
              }
            }}
            className="settings-action-button settings-row-action hover-bg"
          >
            <FileIcon size={14} />
            {t("settings.everyday.open_config")}
          </button>
        </div>
        {configError && <p role="alert" title={configError} className="settings-row-error">{t("settings.config_error")}</p>}
        {openConfigError && <p role="alert" className="settings-row-error">{t("settings.config.open_error")}</p>}
        <ShortcutRecorder />
        <details className="settings-shortcuts-cheatsheet">
          <summary>{t("settings.shortcuts.view_all")}</summary>
          <dl className="settings-shortcuts-grid">
            {REFERENCE_SHORTCUTS.map((item) => {
              const raw = item.fixed ?? keybindings[item.action as KeybindingAction];
              if (!raw) return null;
              return (
                <div key={item.action} className="settings-shortcut-item">
                  <dt>{t(item.labelKey)}</dt>
                  <dd><kbd className="ui-kbd">{formatShortcut(raw)}</kbd></dd>
                </div>
              );
            })}
          </dl>
        </details>
      </section>
      <PrivacySetting />
    </div>
  );
}
