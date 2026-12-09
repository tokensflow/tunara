import { useUIStore } from "@/state/ui";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "@/modules/i18n";
import {
  IS_MAC,
  SECTION_HINT,
  SECTION_LABEL_INLINE,
  ToggleRow,
  TOGGLE_ROW,
} from "./controls";

/** Screen reader and OS privacy affordances. */
export function AccessibilitySettings() {
  const t = useT();
  const terminalScreenReaderMode = useUIStore((s) => s.terminalScreenReaderMode);
  const setTerminalScreenReaderMode = useUIStore((s) => s.setTerminalScreenReaderMode);

  return (
    <div>
      <ToggleRow
        label={t("settings.appearance.screen_reader_mode")}
        hint={t("settings.appearance.screen_reader_mode.hint")}
        checked={terminalScreenReaderMode}
        onChange={setTerminalScreenReaderMode}
      />
      {IS_MAC && (
        <div className="accessibility-settings-div">
          <div style={TOGGLE_ROW}>
            <span style={SECTION_LABEL_INLINE}>{t("settings.privacy.title")}</span>
            <button
              type="button"
              onClick={() => {
                invoke("open_privacy_settings").catch(() => {});
              }}
              className="settings-action-button hover-bg accessibility-settings-button"
            >
              {t("settings.privacy.open_system")}
            </button>
          </div>
          <div style={SECTION_HINT}>{t("settings.privacy.hint")}</div>
        </div>
      )}
    </div>
  );
}
