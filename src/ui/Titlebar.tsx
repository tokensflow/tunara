import { memo, useState } from "react";
import { type Session } from "./types";
import { useUIStore } from "@/state/ui";
import { platform } from "@tauri-apps/plugin-os";
import { useT } from "@/modules/i18n";
import { tryGetCurrentWindow } from "@/ui/lib/current-window";
import { handleBorderlessTitlebarMouseDown } from "@/ui/lib/titlebar-drag";
import { ContextMenu, type MenuEntry } from "./ContextMenu";
import { Tooltip } from "./Tooltip";
import { Gear, Icon, MagnifyingGlass, Minus, Plus, SidebarSimple, Square, X } from "@/ui/icons";
import { AttentionRow } from "./AttentionRow";
import { formatShortcut } from "./formatShortcut";

let _isMac = true;
try { _isMac = platform() === "macos"; } catch { _isMac = navigator.platform.toLowerCase().includes("mac"); }

const TITLEBAR_ICON_STYLE: React.CSSProperties = { width: 16, height: 16, flexShrink: 0 };
// Centre the controls on the traffic lights: AppKit places them differently on
// each macOS release, so useInit measures them into --traffic-light-center.
const MAC_TITLEBAR_CONTROL_TRANSFORM = "translateY(calc(var(--traffic-light-center) - var(--h-titlebar) / 2))";

interface TitlebarProps {
  sessions: Session[];
  panelVisible: boolean;
  sidebarVisible: boolean;
  onToggleSidebar: () => void;
  onTogglePanel: () => void;
  onSelectSession: (id: string) => void;
  onCloseSession: (id: string) => void;
  onNewTerminal: () => void;
  onNewTerminalInDirectory: () => void;
  onOpenSettings: () => void;
}

function PanelLeftIcon({ active }: { active: boolean }) {
  return (
    <Icon
      icon={SidebarSimple}
      size={16}
      style={{ ...TITLEBAR_ICON_STYLE, color: active ? "var(--c-accent)" : "currentColor" }}
    />
  );
}

function WindowControls() {
  const t = useT();
  const win = tryGetCurrentWindow();
  if (!win) return null;
  const btnBase: React.CSSProperties = {
    width: 28,
    height: 28,
    border: "none",
    background: "transparent",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: "var(--c-text-4)",
    borderRadius: "var(--r-btn)",
    flexShrink: 0,
  };
  return (
    <div className="window-controls-div">
      <Tooltip label={t("titlebar.window.minimize")}>
        <button
          type="button"
          onClick={() => win.minimize()}
          aria-label={t("titlebar.window.minimize")}
          className="hover-bg"
          style={btnBase}
        >
          <Icon icon={Minus} size={12} weight="bold" />
        </button>
      </Tooltip>
      <Tooltip label={t("titlebar.window.maximize")}>
        <button
          type="button"
          onClick={() => win.toggleMaximize()}
          aria-label={t("titlebar.window.maximize")}
          className="hover-bg"
          style={btnBase}
        >
          <Icon icon={Square} size={11} />
        </button>
      </Tooltip>
      <Tooltip label={t("common.close")}>
        <button
          type="button"
          onClick={() => win.close()}
          aria-label={t("common.close")}
          className="hover-close"
          style={btnBase}
        >
          <Icon icon={X} size={12} weight="bold" />
        </button>
      </Tooltip>
    </div>
  );
}

function TitlebarImpl({
  sessions,
  panelVisible,
  sidebarVisible,
  onToggleSidebar,
  onTogglePanel,
  onSelectSession,
  onCloseSession: _onCloseSession,
  onNewTerminal,
  onNewTerminalInDirectory,
  onOpenSettings,
}: TitlebarProps) {
  const t = useT();
  const trafficLightWidth = useUIStore((s) => s.trafficLightWidth);
  const commandShortcut = useUIStore((s) => s.keybindings.commandPalette);
  const newTerminalShortcut = useUIStore((s) => s.keybindings.newTerminal);
  const togglePanelShortcut = useUIStore((s) => s.keybindings.togglePanel);
  const [newTerminalMenu, setNewTerminalMenu] = useState<{
    items: MenuEntry[];
    position: { x: number; y: number };
  } | null>(null);

  const openNewTerminalMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setNewTerminalMenu({
      position: event.type === "contextmenu"
        ? { x: event.clientX, y: event.clientY }
        : { x: rect.left, y: rect.bottom },
      items: [
        { id: "new-terminal", label: t("common.new_terminal"), icon: "terminal", action: onNewTerminal },
        { id: "new-terminal-directory", label: t("titlebar.new_terminal_in_directory"), icon: "folder", action: onNewTerminalInDirectory },
        null,
        { id: "ssh-hosts", label: t("ssh.dashboard.title"), icon: "ssh", action: () => useUIStore.getState().openSshHosts() },
        { id: "new-ssh-session", label: t("titlebar.new_ssh_session"), icon: "ssh", action: () => useUIStore.getState().openSshConnect() },
      ],
    });
  };

  const borderlessChrome = document.documentElement.dataset.chrome === "borderless";
  const titlebarControlTransform = _isMac ? MAC_TITLEBAR_CONTROL_TRANSFORM : undefined;
  return (
    <div
      className="tunara-titlebar titlebar-impl-div"
      data-tauri-drag-region={borderlessChrome ? undefined : "deep"}
      onMouseDown={borderlessChrome ? handleBorderlessTitlebarMouseDown : undefined}
      
    >
      <div
        className="titlebar-leading"
        style={{ transform: titlebarControlTransform }}
      >
        {trafficLightWidth > 0 && <div style={{ width: trafficLightWidth, flexShrink: 0 }} />}
        {sessions.length > 0 && (
          <Tooltip label={t("titlebar.toggle_sidebar")}>
          <button
            onClick={onToggleSidebar}
            aria-label={t("titlebar.toggle_sidebar")}
            aria-pressed={sidebarVisible}
            
            className="hover-bg titlebar-impl-button"
          >
            <PanelLeftIcon active={sidebarVisible} />
          </button>
          </Tooltip>
        )}
        {!sidebarVisible && <AttentionRow compact sessions={sessions} onSelectSession={onSelectSession} />}
        {(!sidebarVisible || sessions.length === 0) && (
          <Tooltip label={`${t("titlebar.new_menu")} · ${t("common.new_terminal")}`} shortcut={newTerminalShortcut}>
            <button onClick={openNewTerminalMenu} onContextMenu={openNewTerminalMenu} aria-label={t("titlebar.new_menu")} aria-haspopup="menu" aria-expanded={Boolean(newTerminalMenu)} className="hover-bg titlebar-impl-button-2">
              <Icon icon={Plus} size={13} weight="bold" />
            </button>
          </Tooltip>
        )}
      </div>

      <div
        className="titlebar-trailing"
        style={{ transform: titlebarControlTransform }}
      >
        <Tooltip label={t("sidebar.search.commands")} shortcut={commandShortcut}>
          <button
            type="button"
            className="titlebar-search hover-bg"
            onClick={() => useUIStore.getState().setOverlay("command-palette")}
            aria-label={t("sidebar.search.commands")}
          >
            <Icon icon={MagnifyingGlass} size={13} aria-hidden="true" />
            <span>{t("titlebar.search")}</span>
            {commandShortcut && <kbd className="titlebar-search-shortcut" aria-hidden="true">{formatShortcut(commandShortcut)}</kbd>}
          </button>
        </Tooltip>
        {sessions.length > 0 && <Tooltip label={panelVisible ? t("titlebar.panel.hide") : t("titlebar.panel.show")} shortcut={togglePanelShortcut}>
          <button type="button" onClick={onTogglePanel} aria-label={panelVisible ? t("titlebar.panel.hide") : t("titlebar.panel.show")} aria-pressed={panelVisible} className="hover-bg titlebar-impl-button titlebar-panel-toggle">
            <Icon icon={SidebarSimple} size={16} style={{ transform: "scaleX(-1)" }} />
          </button>
        </Tooltip>}
        <Tooltip label={t("common.settings")}>
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label={t("common.settings")}
          
          className="hover-bg titlebar-impl-button"
        >
          <Icon icon={Gear} size={16} />
        </button>
        </Tooltip>

        {!_isMac && <WindowControls />}
      </div>
      {newTerminalMenu && (
        <ContextMenu
          items={newTerminalMenu.items}
          position={newTerminalMenu.position}
          onClose={() => setNewTerminalMenu(null)}
        />
      )}
    </div>
  );
}

// Memoized: props are store primitives + module-level/useCallback-stable
// callbacks from App, so dragging the sidebar width no longer re-renders
// the titlebar (and its tabs) on every pointer frame.
export const Titlebar = memo(TitlebarImpl);
