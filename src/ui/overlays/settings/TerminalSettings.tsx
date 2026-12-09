import { useUIStore, type ExternalEditor, EXTERNAL_EDITORS, EDITOR_LABELS } from "@/state/ui";
import { useT } from "@/modules/i18n";
import { TERMINAL_RENDERER_PREFERENCES } from "@/modules/terminal/lib/terminal-renderer-policy";
import { useTerminalGpuHealth, type TerminalGpuHealth } from "@/ui/useTerminalWebgl";
import {
  SECTION_HINT,
  SECTION_LABEL,
  Segmented,
  ToggleRow,
} from "./controls";
import { AccessibilitySettings } from "./AccessibilitySettings";

const RENDERER_LABEL_KEYS = {
  auto: "settings.terminal.renderer.auto",
  gpu: "settings.terminal.renderer.gpu",
  compat: "settings.terminal.renderer.compat",
} as const;

function rendererStatusKey(health: TerminalGpuHealth): string {
  if (health.gpuFault) return "settings.terminal.renderer.status.fault";
  switch (health.selfCheck) {
    case "passed": return "settings.terminal.renderer.status.passed";
    case "failed": return "settings.terminal.renderer.status.failed";
    case "unavailable": return "settings.terminal.renderer.status.unavailable";
    default: return "settings.terminal.renderer.status.pending";
  }
}

/** Terminal: renderer, host modifier, clipboard, bell, editor, accessibility. */
export function TerminalSettings() {
  const t = useT();
  const terminalRenderer = useUIStore((s) => s.terminalRenderer);
  const setTerminalRenderer = useUIStore((s) => s.setTerminalRenderer);
  const gpuHealth = useTerminalGpuHealth();
  const bellNotification = useUIStore((s) => s.bellNotification);
  const setBellNotification = useUIStore((s) => s.setBellNotification);
  const terminalClipboardWrite = useUIStore((s) => s.terminalClipboardWrite);
  const setTerminalClipboardWrite = useUIStore((s) => s.setTerminalClipboardWrite);
  const terminalHostModifier = useUIStore((s) => s.terminalHostModifier);
  const setTerminalHostModifier = useUIStore((s) => s.setTerminalHostModifier);
  const terminalOptionAsMeta = useUIStore((s) => s.terminalOptionAsMeta);
  const setTerminalOptionAsMeta = useUIStore((s) => s.setTerminalOptionAsMeta);
  const scrollback = useUIStore((s) => s.scrollback);
  const setScrollback = useUIStore((s) => s.setScrollback);
  const externalEditor = useUIStore((s) => s.externalEditor);
  const setExternalEditor = useUIStore((s) => s.setExternalEditor);

  const scrollbackChoice = scrollback <= 5_000 ? "5000" : scrollback <= 10_000 ? "10000" : scrollback <= 50_000 ? "50000" : "100000";

  return (
    <div>
      <div className="terminal-settings-div">
        <div style={SECTION_LABEL}>{t("settings.terminal.renderer")}</div>
        <Segmented
          ariaLabel={t("settings.terminal.renderer")}
          options={TERMINAL_RENDERER_PREFERENCES.map((renderer) => ({ id: renderer, label: t(RENDERER_LABEL_KEYS[renderer]) }))}
          value={terminalRenderer}
          onChange={setTerminalRenderer}
        />
        <div style={SECTION_HINT}>{t("settings.terminal.renderer.hint")}</div>
        {terminalRenderer === "auto" && (
          <div style={SECTION_HINT} data-testid="terminal-renderer-status">
            {t(rendererStatusKey(gpuHealth))}
            {gpuHealth.report?.reason && <code className="terminal-settings-code">{gpuHealth.report.reason}</code>}
          </div>
        )}
      </div>
      <div className="settings-terminal-interactions" style={{ marginBottom: 24 }}>
        <label htmlFor="terminal-host-modifier" className="settings-interaction-row terminal-settings-label" >
          <span>{t("settings.appearance.host_modifier")}</span>
          <select
            id="terminal-host-modifier"
            className="ui-control settings-control"
            value={terminalHostModifier}
            onChange={(event) => setTerminalHostModifier(event.target.value as "shift" | "meta" | "alt")}
          >
            <option value="shift">Shift</option>
            <option value="meta">Cmd/Meta</option>
            <option value="alt">Alt/Option</option>
          </select>
        </label>
        <div style={SECTION_HINT}>{t("settings.appearance.host_modifier.hint")}</div>
      </div>
      <ToggleRow label={t("settings.terminal.option_as_meta")} hint={t(terminalOptionAsMeta && terminalHostModifier === "alt" ? "settings.terminal.option_as_meta.conflict" : "settings.terminal.option_as_meta.hint")} checked={terminalOptionAsMeta} onChange={() => setTerminalOptionAsMeta(!terminalOptionAsMeta)} />
      <ToggleRow label={t("settings.appearance.bell_notification")} hint={t("settings.appearance.bell_notification.hint")} checked={bellNotification} onChange={setBellNotification} />
      <ToggleRow label={t("settings.appearance.clipboard_write")} hint={t("settings.appearance.clipboard_write.hint")} checked={terminalClipboardWrite} onChange={() => setTerminalClipboardWrite(!terminalClipboardWrite)} />
      <div className="terminal-settings-div">
        <div style={SECTION_LABEL}>{t("settings.terminal.scrollback")}</div>
        <Segmented
          ariaLabel={t("settings.terminal.scrollback")}
          options={[
            { id: "5000", label: "5,000" },
            { id: "10000", label: "10,000" },
            { id: "50000", label: "50,000" },
            { id: "100000", label: "100,000" },
          ]}
          value={scrollbackChoice}
          onChange={(value) => setScrollback(Number(value))}
        />
        <div style={SECTION_HINT}>{t("settings.terminal.scrollback.hint")}</div>
      </div>
      <div className="terminal-settings-div-2">
        <div style={SECTION_LABEL}>{t("settings.appearance.external_editor")}</div>
        <Segmented
          ariaLabel={t("settings.appearance.external_editor")}
          options={EXTERNAL_EDITORS.map((ed: ExternalEditor) => ({ id: ed, label: EDITOR_LABELS[ed] }))}
          value={externalEditor}
          onChange={setExternalEditor}
        />
      </div>
      <AccessibilitySettings />
    </div>
  );
}
