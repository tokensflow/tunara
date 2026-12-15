import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirm as tauriConfirmDialog } from "@tauri-apps/plugin-dialog";
import { consumePendingSettingsSection } from "@/state/ui";
import { useT } from "@/modules/i18n";
import { CloseIcon } from "../shared";
import { AppSettings } from "./settings/AppSettings";
import { AppearanceSettings } from "./settings/AppearanceSettings";
import { CliSettings } from "./settings/CliSettings";
import { EverydayAppearance } from "./settings/EverydayAppearance";
import { GeneralSettings } from "./settings/GeneralSettings";
import { SshSettings } from "./settings/SshSettings";
import { TerminalSettings } from "./settings/TerminalSettings";
import { useCliStatus } from "./settings/useCliStatus";
import { useAppUpdate } from "./useAppUpdate";
import { Modal, MODAL_COLUMN_LAYOUT } from "./Modal";
import { focusTabById, resolveRovingTabId } from "../lib/tab-list-navigation";

export const SETTINGS_TABS = [
  { id: "general", label: "settings.nav.general" },
  { id: "appearance", label: "settings.section.appearance" },
  { id: "terminal", label: "settings.section.terminal" },
  { id: "ssh", label: "settings.nav.ssh" },
  { id: "cli", label: "settings.advanced.cli" },
  { id: "about", label: "settings.section.about" },
] as const;

export type SettingsTab = typeof SETTINGS_TABS[number]["id"];

/** Section ids from before the tabbed layout, still used by toasts and deep links. */
const LEGACY_SECTIONS: Record<string, SettingsTab> = {
  "appearance-options": "appearance",
  advanced: "cli",
};

export function settingsTabFor(section: string | null | undefined): SettingsTab | null {
  if (!section) return null;
  if (SETTINGS_TABS.some(({ id }) => id === section)) return section as SettingsTab;
  return LEGACY_SECTIONS[section] ?? null;
}

function SettingsPage({ id, title, children }: { id: SettingsTab; title: string; children: ReactNode }) {
  return (
    <section id={`settings-section-${id}`} className="settings-details-section" tabIndex={-1} aria-label={title}>
      <h2 className="settings-layout-heading">{title}</h2>
      {children}
    </section>
  );
}

function CliPage() {
  const t = useT();
  const cliStatus = useCliStatus();
  const [resetOverridesError, setResetOverridesError] = useState(false);
  return (
    <SettingsPage id="cli" title={t("settings.advanced.cli")}>
      <CliSettings {...cliStatus} />
      <button
        type="button"
        onClick={async () => {
          const ok = await tauriConfirmDialog(t("settings.cli.reset_overrides.confirm"), { kind: "warning" });
          if (!ok) return;
          setResetOverridesError(false);
          try {
            await invoke("clear_bin_overrides");
            cliStatus.loadCliStatus();
          } catch {
            setResetOverridesError(true);
          }
        }}
        className="settings-action-button settings-row-action hover-bg advanced-settings-button"
      >
        {t("settings.cli.reset_overrides")}
      </button>
      {resetOverridesError && <p className="settings-row-error" role="alert">{t("settings.cli.reset_overrides.error")}</p>}
    </SettingsPage>
  );
}

export function Settings({ onClose }: { onClose: () => void }) {
  const t = useT();
  const appUpdate = useAppUpdate();
  const [tab, setTab] = useState<SettingsTab>(() => settingsTabFor(consumePendingSettingsSection()) ?? "general");
  const panelRef = useRef<HTMLDivElement>(null);

  // Each tab starts at its top; the old single page kept one scroll position for all.
  useEffect(() => { panelRef.current?.scrollTo?.({ top: 0 }); }, [tab]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const ids = SETTINGS_TABS.map(({ id }) => id);
    const current = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-id]")?.dataset.tabId;
    if (!current) return;
    const next = resolveRovingTabId(ids, current, event.key);
    if (!next || next === current) return;
    event.preventDefault();
    setTab(next as SettingsTab);
    focusTabById(event.currentTarget, next);
  };

  let page: ReactNode;
  switch (tab) {
    case "general":
      page = <SettingsPage id="general" title={t("settings.nav.general")}><GeneralSettings /></SettingsPage>;
      break;
    case "appearance":
      page = <section id="settings-section-appearance" tabIndex={-1}><EverydayAppearance /><AppearanceSettings /></section>;
      break;
    case "terminal":
      page = <SettingsPage id="terminal" title={t("settings.section.terminal")}><TerminalSettings /></SettingsPage>;
      break;
    case "ssh":
      page = <SettingsPage id="ssh" title={t("settings.section.ssh")}><SshSettings /></SettingsPage>;
      break;
    case "cli":
      page = <CliPage />;
      break;
    case "about":
      page = <SettingsPage id="about" title={t("settings.section.about")}><AppSettings {...appUpdate} /></SettingsPage>;
      break;
  }

  return (
    <Modal labelledBy="settings-title" onRequestClose={onClose} initialFocus="container" className="settings-dialog" style={{ ...MODAL_COLUMN_LAYOUT, width: 760, maxWidth: "calc(100vw - 32px)" }}>
      <div className="settings-body">
      <nav className="settings-nav" aria-labelledby="settings-title">
        <h1 id="settings-title">{t("settings.title")}</h1>
        <div
          role="tablist" aria-orientation="vertical"
          aria-labelledby="settings-title"
          className="settings-nav-list"
          onKeyDown={onTabKeyDown}
          // The focus ring follows the input: a click shows only the selected fill.
          onPointerDown={(event) => { event.currentTarget.dataset.pointer = ""; }}
          onKeyDownCapture={(event) => { delete event.currentTarget.dataset.pointer; }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) delete event.currentTarget.dataset.pointer;
          }}
        >
          {SETTINGS_TABS.map(({ id, label }) => (
            <button
              key={id}
              id={`settings-tab-${id}`}
              type="button"
              role="tab"
              data-tab-id={id}
              aria-selected={tab === id}
              aria-controls="settings-tabpanel"
              tabIndex={tab === id ? 0 : -1}
              className="settings-nav-item"
              aria-current={tab === id ? "true" : undefined}
              onClick={() => setTab(id)}
            >
              {t(label)}
            </button>
          ))}
        </div>
      </nav>
      <div className="settings-main">
      <div className="settings-dialog-header">
        <p className="settings-layout-hint">{t("settings.everyday.subtitle")}</p>
        <button type="button" onClick={onClose} aria-label={t("common.close")} className="settings-close hover-bg">
          <CloseIcon size={13} strokeWidth={2.2} />
        </button>
      </div>

      <div id="settings-tabpanel" ref={panelRef} role="tabpanel" aria-labelledby={`settings-tab-${tab}`} className="scroll-fade-y">
        {page}
      </div>

      <div className="settings-dialog-footer">
        <kbd className="settings-key-hint">{t("common.escape")}</kbd>
        <button type="button" onClick={onClose} className="settings-done hover-primary">{t("common.done")}</button>
      </div>
      </div>
      </div>
    </Modal>
  );
}
