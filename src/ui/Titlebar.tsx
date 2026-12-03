import { memo, useMemo, useState } from "react";
import { type Session } from "./types";
import { useUIStore } from "@/state/ui";
import { platform } from "@tauri-apps/plugin-os";
import { useT } from "@/modules/i18n";
import { tryGetCurrentWindow } from "@/ui/lib/current-window";
import { handleBorderlessTitlebarMouseDown } from "@/ui/lib/titlebar-drag";
import { ContextMenu, type MenuEntry } from "./ContextMenu";
import { Tooltip } from "./Tooltip";
import { Gear, Icon, Minus, Plus, SidebarSimple, Square, X } from "@/ui/icons";
import {
  CONNECTION_TONE_COLORS,
  groupSessionsForSidebar,
  representativeSession,
  sidebarGroupKey,
  sshConnectionPhaseTone,
  titlebarDeviceCaption,
} from "@/modules/session/sidebar-groups";
import type { ConnectionPhase } from "@/modules/terminal/lib/connection-state";

let _isMac = true;
try { _isMac = platform() === "macos"; } catch { _isMac = navigator.platform.toLowerCase().includes("mac"); }

const TITLEBAR_ICON_STYLE: React.CSSProperties = { width: 16, height: 16, flexShrink: 0 };
const MAC_TITLEBAR_CONTROL_Y_OFFSET = -1;

interface TitlebarProps {
  sessions: Session[];
  activeSessionId: string;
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

function deviceConnectionColor(phase: ConnectionPhase | null): string {
  return phase ? CONNECTION_TONE_COLORS[sshConnectionPhaseTone(phase)].color : "var(--c-text-7)";
}

function DeviceIdentityContent({
  label,
  kind,
  connectionPhase,
}: {
  label: string;
  kind: "local" | "ssh" | null;
  connectionPhase: ConnectionPhase | null;
}) {
  return (
    <>
      {kind === "ssh" && (
        <span
          aria-hidden="true"
          data-titlebar-connection-phase={connectionPhase ?? "unknown"}
          style={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: deviceConnectionColor(connectionPhase),
            flexShrink: 0,
          }}
        />
      )}
      <span className="device-identity-content-span">
        {label}
      </span>
    </>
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
  activeSessionId,
  panelVisible,
  sidebarVisible,
  onToggleSidebar,
  onTogglePanel,
  onSelectSession: _onSelectSession,
  onCloseSession: _onCloseSession,
  onNewTerminal,
  onNewTerminalInDirectory,
  onOpenSettings,
}: TitlebarProps) {
  const t = useT();
  const deviceCaption = useMemo(() => {
    const groups = groupSessionsForSidebar(sessions);
    const active = sessions.find((session) => session.id === activeSessionId) ?? sessions[0];
    const group = active
      ? groups.find((candidate) => candidate.key === sidebarGroupKey(active)) ?? null
      : null;
    if (!group) return null;
    const { label, detail } = titlebarDeviceCaption(group);
    const currentSession = representativeSession(group.sessions, activeSessionId);
    return {
      key: group.key,
      kind: group.kind,
      label,
      detail,
      connectionPhase: group.kind === "ssh" ? currentSession?.connection?.phase ?? null : null,
    };
  }, [sessions, activeSessionId]);
  const trafficLightWidth = useUIStore((s) => s.trafficLightWidth);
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
        { id: "new-ssh-session", label: t("titlebar.new_ssh_session"), icon: "ssh", action: () => useUIStore.getState().openSshConnect() },
      ],
    });
  };

  const borderlessChrome = document.documentElement.dataset.chrome === "borderless";
  const titlebarControlTransform = _isMac ? `translateY(${MAC_TITLEBAR_CONTROL_Y_OFFSET}px)` : undefined;
  const deviceConnectionLabel = deviceCaption?.connectionPhase
    ? t(`connection.phase.${deviceCaption.connectionPhase}`)
    : "";
  const deviceAccessibleName = deviceCaption
    ? [
        deviceCaption.kind === "ssh"
          ? `${deviceCaption.label}, ${t("workspace.ssh")}`
          : deviceCaption.label,
        deviceConnectionLabel,
      ].filter(Boolean).join(", ")
    : "";
  const deviceTitle = deviceCaption
    ? [deviceCaption.detail || deviceCaption.label, deviceConnectionLabel].filter(Boolean).join(" · ")
    : "";
  const deviceIdentityStyle = {
    height: "var(--h-titlebar-control)",
    maxWidth: "100%",
    padding: "0 8px",
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
    transform: titlebarControlTransform,
  } satisfies React.CSSProperties;

  return (
    <div
      className="tunara-titlebar titlebar-impl-div"
      data-tauri-drag-region={borderlessChrome ? undefined : "deep"}
      onMouseDown={borderlessChrome ? handleBorderlessTitlebarMouseDown : undefined}
      
    >
      <div
        className="titlebar-leading"
        style={{
          display: "flex",
          alignItems: "center",
          flexShrink: 0,
          height: "100%",
          boxSizing: "border-box",
          transform: titlebarControlTransform,
        }}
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
        {(!sidebarVisible || sessions.length === 0) && (
          <Tooltip label={`${t("titlebar.new_menu")} · ${t("common.new_terminal")}`} shortcut={newTerminalShortcut}>
            <button onClick={openNewTerminalMenu} onContextMenu={openNewTerminalMenu} aria-label={t("titlebar.new_menu")} aria-haspopup="menu" aria-expanded={Boolean(newTerminalMenu)} className="hover-bg titlebar-impl-button-2">
              <Icon icon={Plus} size={13} weight="bold" />
            </button>
          </Tooltip>
        )}
      </div>

      {deviceCaption && (
        <button
          type="button"
          className="titlebar-command-pill hover-bg"
          onClick={() => useUIStore.getState().setOverlay("command-palette")}
          data-titlebar-device={deviceCaption.key}
          data-titlebar-device-kind={deviceCaption.kind}
          title={deviceTitle}
          aria-label={deviceAccessibleName}
          style={deviceIdentityStyle}
        >
          <DeviceIdentityContent
            label={deviceCaption.label}
            kind={deviceCaption.kind}
            connectionPhase={deviceCaption.connectionPhase}
          />
        </button>
      )}

      <div
        className="titlebar-trailing"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 4,
          paddingRight: 12,
          flexShrink: 0,
          transform: titlebarControlTransform,
        }}
      >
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
