import { useState, type KeyboardEvent } from "react";
import { useT } from "@/modules/i18n";
import { useUIStore } from "@/state/ui";
import {
  DEFAULT_KEYBINDINGS,
  captureKeybinding,
  checkRecordedShortcut,
  portableKeybinding,
  type KeybindingAction,
  type RecordedShortcutCheck,
} from "@/modules/config/keybindings";
import { formatShortcut } from "../../formatShortcut";

/** Actions people actually rebind; the rest stay in config.toml. */
export const RECORDABLE_SHORTCUTS: ReadonlyArray<{ action: KeybindingAction; labelKey: string }> = [
  { action: "newTerminal", labelKey: "common.new_terminal" },
  { action: "closeSession", labelKey: "palette.cmd.close_current_session" },
  { action: "commandPalette", labelKey: "settings.shortcuts.command_palette" },
  { action: "globalTerminalSearch", labelKey: "palette.cmd.global_terminal_search" },
  { action: "openSettings", labelKey: "common.open_settings" },
  { action: "toggleSidebar", labelKey: "palette.cmd.toggle_sidebar" },
  { action: "togglePanel", labelKey: "palette.cmd.toggle_panel" },
  { action: "splitHorizontal", labelKey: "palette.cmd.split_horizontal" },
  { action: "splitVertical", labelKey: "palette.cmd.split_vertical" },
  { action: "focusLatestAttention", labelKey: "palette.cmd.focus_latest_attention" },
  { action: "copySelection", labelKey: "palette.cmd.copy_selection" },
  { action: "safePaste", labelKey: "palette.cmd.safe_paste" },
];

const LABEL_BY_ACTION = new Map(RECORDABLE_SHORTCUTS.map(({ action, labelKey }) => [action, labelKey]));

export function ShortcutRecorder() {
  const t = useT();
  const keybindings = useUIStore((s) => s.keybindings);
  const setKeybinding = useUIStore((s) => s.setKeybinding);
  const [recording, setRecording] = useState<KeybindingAction | null>(null);
  const [rejected, setRejected] = useState<{ action: KeybindingAction; check: Exclude<RecordedShortcutCheck, { ok: true }> } | null>(null);

  const rejection = (check: Exclude<RecordedShortcutCheck, { ok: true }>) => check.reason === "conflict"
    ? t("settings.shortcuts.conflict", { action: t(LABEL_BY_ACTION.get(check.conflictWith) ?? "settings.shortcuts.other_action") })
    : t(check.reason === "needs-modifier" ? "settings.shortcuts.needs_modifier" : "settings.shortcuts.terminal_risk");

  const onRecordKey = (action: KeybindingAction, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      setRecording(null);
      return;
    }
    const captured = captureKeybinding(event);
    if (!captured) return; // a modifier on its own: keep listening
    const binding = portableKeybinding(captured);
    const check = checkRecordedShortcut(keybindings, action, binding);
    if (!check.ok) {
      setRejected({ action, check });
      return;
    }
    setKeybinding(action, binding);
    setRejected(null);
    setRecording(null);
  };

  return (
    <ul className="settings-shortcut-recorder" aria-label={t("settings.everyday.shortcuts")}>
      {RECORDABLE_SHORTCUTS.map(({ action, labelKey }) => {
        const active = recording === action;
        const current = keybindings[action];
        const customized = current !== DEFAULT_KEYBINDINGS[action];
        const error = rejected?.action === action ? rejection(rejected.check) : null;
        return (
          <li key={action} className="settings-shortcut-row" data-recording={active || undefined}>
            <span className="settings-shortcut-label">{t(labelKey)}</span>
            {customized && !active && (
              <button type="button" className="settings-shortcut-reset hover-bg" onClick={() => setKeybinding(action, DEFAULT_KEYBINDINGS[action])}>
                {t("settings.shortcuts.reset")}
              </button>
            )}
            <button
              type="button"
              className="settings-shortcut-key"
              data-modal-escape={active ? "local" : undefined}
              aria-pressed={active}
              aria-label={`${t(labelKey)}: ${current ? formatShortcut(current) : t("settings.shortcuts.unset")}. ${t("settings.shortcuts.record")}`}
              aria-describedby={error ? `shortcut-error-${action}` : undefined}
              onClick={() => { setRejected(null); setRecording(active ? null : action); }}
              onKeyDown={active ? (event) => onRecordKey(action, event) : undefined}
              onBlur={() => { if (active) setRecording(null); }}
            >
              {active ? t("settings.shortcuts.recording") : current ? <kbd className="ui-kbd">{formatShortcut(current)}</kbd> : t("settings.shortcuts.unset")}
            </button>
            {error && <p id={`shortcut-error-${action}`} role="alert" className="settings-shortcut-error">{error}</p>}
          </li>
        );
      })}
    </ul>
  );
}
