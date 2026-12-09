import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirm as tauriConfirmDialog } from "@tauri-apps/plugin-dialog";
import { consumePendingSettingsSection, useUIStore } from "@/state/ui";
import { useT } from "@/modules/i18n";
import { CloseIcon } from "../shared";
import { FileIcon } from "../icons";
import { formatShortcut } from "../formatShortcut";
import type { KeybindingAction } from "@/modules/config/keybindings";
import { AppSettings } from "./settings/AppSettings";
import { AppearanceSettings } from "./settings/AppearanceSettings";
import { CliSettings } from "./settings/CliSettings";
import { DefaultFolderSetting } from "./settings/DefaultFolderSetting";
import { EverydayAppearance } from "./settings/EverydayAppearance";
import { SshSettings } from "./settings/SshSettings";
import { TerminalSettings } from "./settings/TerminalSettings";
import { useCliStatus } from "./settings/useCliStatus";
import { useAppUpdate } from "./useAppUpdate";
import { Modal, MODAL_COLUMN_LAYOUT } from "./Modal";

const advancedSections = ["appearance-options", "terminal", "ssh", "advanced"] as const;
const navSections = [
  { id: "appearance", label: "settings.section.appearance" },
  { id: "general", label: "settings.nav.general" },
  { id: "appearance-options", label: "settings.advanced.appearance" },
  { id: "terminal", label: "settings.section.terminal" },
  { id: "ssh", label: "settings.nav.ssh" },
  { id: "advanced", label: "settings.advanced.cli" },
  { id: "about", label: "settings.section.about" },
] as const;

/** Sections in page order with the nav item each one lights up. */
const spySections = [
  ["appearance", "appearance"],
  ["general", "general"],
  ["appearance-options", "appearance-options"],
  ["terminal", "terminal"],
  ["ssh", "ssh"],
  ["advanced", "advanced"],
  ["about", "about"],
] as const;

const SHORTCUT_CHEATSHEET: ReadonlyArray<{ action: KeybindingAction | "splitZoom"; labelKey: string; fixed?: string }> = [
  { action: "newTerminal", labelKey: "sidebar.new_terminal" },
  { action: "closeSession", labelKey: "palette.cmd.close_current_session" },
  { action: "commandPalette", labelKey: "sidebar.search.commands" },
  { action: "globalTerminalSearch", labelKey: "palette.cmd.global_terminal_search" },
  { action: "openSettings", labelKey: "settings.title" },
  { action: "toggleSidebar", labelKey: "palette.cmd.toggle_sidebar" },
  { action: "togglePanel", labelKey: "palette.cmd.toggle_panel" },
  { action: "splitHorizontal", labelKey: "palette.cmd.split_horizontal" },
  { action: "splitVertical", labelKey: "palette.cmd.split_vertical" },
  { action: "splitZoom", labelKey: "palette.cmd.split_zoom", fixed: "Mod+Shift+Enter" },
  { action: "focusSplitLeft", labelKey: "palette.cmd.focus_pane_left" },
  { action: "focusSplitRight", labelKey: "palette.cmd.focus_pane_right" },
  { action: "focusSplitUp", labelKey: "palette.cmd.focus_pane_up" },
  { action: "focusSplitDown", labelKey: "palette.cmd.focus_pane_down" },
  { action: "focusLatestAttention", labelKey: "palette.cmd.focus_latest_attention" },
  { action: "fontSizeUp", labelKey: "palette.cmd.font_size_up" },
  { action: "fontSizeDown", labelKey: "palette.cmd.font_size_down" },
  { action: "fontSizeReset", labelKey: "palette.cmd.font_size_reset" },
  { action: "copySelection", labelKey: "palette.cmd.copy_selection" },
  { action: "safePaste", labelKey: "palette.cmd.safe_paste" },
];

/**
 * The nav item for the section at the top of the scrolled panel: the last
 * rendered section whose top has reached the panel top. At the bottom of the
 * panel the last rendered section wins, since short final sections can never
 * reach the top.
 */
export function settingsSectionInView(
  sections: ReadonlyArray<{ nav: string; top: number | null }>,
  atBottom: boolean,
  threshold = 24,
): string | null {
  const rendered = sections.filter((section): section is { nav: string; top: number } => section.top !== null);
  if (rendered.length === 0) return null;
  if (atBottom) return rendered[rendered.length - 1].nav;
  let current = rendered[0].nav;
  for (const section of rendered) {
    if (section.top <= threshold) current = section.nav;
  }
  return current;
}

function scrollBehavior(): ScrollBehavior {
  return document.documentElement.hasAttribute("data-reduce-motion") ? "auto" : "smooth";
}

function SettingsSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={`settings-section-${id}`} className="settings-details-section" tabIndex={-1} aria-label={title}>
      <h2 className="settings-layout-heading">{title}</h2>
      {children}
    </section>
  );
}

function AdvancedSettings() {
  const t = useT();
  const cliStatus = useCliStatus();
  const [resetOverridesError, setResetOverridesError] = useState(false);

  return (
    <>
      <SettingsSection id="appearance-options" title={t("settings.advanced.appearance")}>
        <AppearanceSettings />
      </SettingsSection>
      <SettingsSection id="terminal" title={t("settings.section.terminal")}>
        <TerminalSettings />
      </SettingsSection>
      <SettingsSection id="ssh" title={t("settings.section.ssh")}>
        <SshSettings />
      </SettingsSection>
      <SettingsSection id="advanced" title={t("settings.advanced.cli")}>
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
      </SettingsSection>
    </>
  );
}

export function Settings({ onClose }: { onClose: () => void }) {
  const t = useT();
  const appUpdate = useAppUpdate();
  const configPath = useUIStore((s) => s.configPath);
  const configError = useUIStore((s) => s.configError);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [openConfigError, setOpenConfigError] = useState(false);
  const [section, setSection] = useState<string | null>(null);
  const [currentSection, setCurrentSection] = useState("appearance");
  const advancedRef = useRef<HTMLButtonElement>(null);
  // A nav click scrolls programmatically; keep its highlight until the user scrolls.
  const navScrollingRef = useRef(false);
  const goTo = (id: string) => {
    if (advancedSections.some((target) => target === id)) setAdvancedOpen(true);
    navScrollingRef.current = true;
    setCurrentSection(id);
    setSection(id);
  };
  const userScrolls = () => { navScrollingRef.current = false; };
  const syncSectionToScroll = (panel: HTMLElement) => {
    if (navScrollingRef.current) return;
    const panelTop = panel.getBoundingClientRect().top;
    const next = settingsSectionInView(
      spySections.map(([id, nav]) => {
        const element = document.getElementById(`settings-section-${id}`);
        return { nav, top: element && element.getClientRects().length > 0 ? element.getBoundingClientRect().top - panelTop : null };
      }),
      panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 2,
    );
    if (next) setCurrentSection(next);
  };

  useEffect(() => {
    const target = consumePendingSettingsSection();
    if (!target) return;
    if (advancedSections.some((id) => id === target)) setAdvancedOpen(true);
    setSection(target);
  }, []);

  useEffect(() => {
    if (!section) return;
    const target = document.getElementById(`settings-section-${section}`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
    setSection(null);
  }, [section]);

  return (
    <Modal labelledBy="settings-title" onRequestClose={onClose} initialFocus="container" className="settings-dialog" style={{ ...MODAL_COLUMN_LAYOUT, width: 720, maxWidth: "calc(100vw - 32px)" }}>
      <div className="settings-body">
      <nav className="settings-nav" aria-label={t("settings.title")}>
        <h1 id="settings-title">{t("settings.title")}</h1>
        {navSections.map(({ id, label }) => (
          <button key={id} type="button" className="settings-nav-item" aria-current={currentSection === id ? "true" : undefined} onClick={() => goTo(id)}>
            {t(label)}
          </button>
        ))}
      </nav>
      <div className="settings-main">
      <div className="settings-dialog-header">
        <p className="settings-layout-hint">{t("settings.everyday.subtitle")}</p>
        <button type="button" onClick={onClose} aria-label={t("common.close")} className="settings-close hover-bg">
          <CloseIcon size={13} strokeWidth={2.2} />
        </button>
      </div>

      <div
        id="settings-tabpanel"
        className="scroll-fade-y"
        onScroll={(event) => syncSectionToScroll(event.currentTarget)}
        onWheel={userScrolls}
        onPointerDown={userScrolls}
        onKeyDown={userScrolls}
      >
        <EverydayAppearance />
        <section id="settings-section-general" tabIndex={-1} className="settings-group" aria-label={t("settings.nav.general")}>
        <h2 className="settings-layout-heading">{t("settings.nav.general")}</h2>
        <DefaultFolderSetting />
        <section className="settings-everyday-row" aria-labelledby="settings-shortcuts-title">
          <div>
            <h3 id="settings-shortcuts-title" className="settings-layout-label">{t("settings.everyday.shortcuts")}</h3>
            <p className="settings-layout-hint">{t("settings.config.shortcuts_hint")}</p>
            {configError && <p role="alert" title={configError} className="settings-row-error">{t("settings.config_error")}</p>}
            {openConfigError && <p role="alert" className="settings-row-error">{t("settings.config.open_error")}</p>}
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
        </section>
        <details className="settings-shortcuts-cheatsheet">
          <summary>{t("settings.shortcuts.view_all")}</summary>
          <dl className="settings-shortcuts-grid">
            {SHORTCUT_CHEATSHEET.map((item) => {
              const raw = item.fixed ?? useUIStore.getState().keybindings[item.action as KeybindingAction];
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

        <button
          type="button"
          className="settings-advanced-summary"
          aria-expanded={advancedOpen}
          aria-controls="settings-advanced-panel"
          aria-labelledby="settings-advanced-title"
          aria-describedby="settings-advanced-hint"
          ref={advancedRef}
          onClick={() => {
            const opening = !advancedOpen;
            setAdvancedOpen(opening);
            // Bring the revealed options into view instead of leaving them below the fold.
            if (opening) requestAnimationFrame(() => advancedRef.current?.scrollIntoView?.({ block: "start", behavior: scrollBehavior() }));
          }}
        >
          <svg aria-hidden="true" className="settings-advanced-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round">
            <path d="M2 5h12M2 11h12M6 3v4m4 2v4" />
          </svg>
          <span>
            <strong id="settings-advanced-title">{t("settings.section.advanced")}</strong>
            <span id="settings-advanced-hint" className="settings-layout-hint">{t("settings.everyday.advanced_hint")}</span>
          </span>
          <span aria-hidden="true" className="settings-advanced-chevron" />
        </button>
        <div id="settings-advanced-panel" hidden={!advancedOpen}>
          <AdvancedSettings />
        </div>

        <SettingsSection id="about" title={t("settings.section.about")}>
          <AppSettings {...appUpdate} />
        </SettingsSection>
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
