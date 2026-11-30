import type { KeyboardEvent, MouseEvent } from "react";
import { CloseIcon, SearchIcon } from "./shared";
import { CaretRight, FolderSimple, HardDrives, Icon, Plus } from "@/ui/icons";
import { useT } from "@/modules/i18n";
import type { SessionCue } from "@/modules/session/session-attention";
import { SessionCueDot } from "./SessionCueDot";
import { DestructiveConfirmNotice } from "./shared";
import { Tooltip } from "./Tooltip";

function FolderIcon() {
  return <Icon icon={FolderSimple} size={13} color="var(--c-text-6)" />;
}

function HostIcon() {
  return <Icon icon={HardDrives} size={13} color="var(--c-text-6)" />;
}

export function SidebarSearchIcon() {
  return <SearchIcon />;
}

export function DirGroupHeader({
  kind = "local",
  label,
  pathTitle,
  count,
  workspace,
  agentCount = 0,
  cue = null,
  collapsed,
  onToggleCollapse,
  onNewTerminal,
  onCloseAll,
  confirmCloseAt = 0,
  onContextMenu,
  onKeyDown,
}: {
  kind?: "local" | "ssh";
  label: string;
  pathTitle: string;
  count: number;
  workspace?: {
    repositoryName: string;
    worktreeName: string;
    branch?: string;
    detached: boolean;
    dirtyFiles?: number;
    ahead?: number;
    behind?: number;
    available: boolean;
    transport: "local" | "ssh";
  };
  agentCount?: number;
  cue?: SessionCue | null;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onNewTerminal?: () => void;
  onCloseAll?: () => void;
  /** Timestamp (ms) when the close-all confirm was armed; 0 = idle. */
  confirmCloseAt?: number;
  onContextMenu?: (e: MouseEvent) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const t = useT();
  const confirmClose = confirmCloseAt > 0;
  const groupName = kind === "ssh" ? label : workspace?.repositoryName || label;
  const newTerminalLabel = kind === "ssh" ? t("sidebar.session.duplicate_host") : t("common.new_terminal_here");
  const closeAllTitle = confirmClose
    ? t("session.close.all_running_hint")
    : kind === "ssh"
      ? t("session.close.all_host_title")
      : t("session.close.all_title");
  const headerContent = (
    <>
      {onToggleCollapse && (
        <Icon
          icon={CaretRight}
          size={10}
          weight="bold"
          color="var(--c-text-5)"
          style={{
            transform: collapsed ? "none" : "rotate(90deg)",
            transition: "transform var(--dur-base) var(--ease-out)",
            flexShrink: 0,
          }}
        />
      )}
      {kind === "ssh" ? <HostIcon /> : <FolderIcon />}
      <span style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: workspace ? 2 : 0 }} title={kind === "ssh" ? `${pathTitle} · ${t("workspace.ssh")}` : pathTitle}>
        <span
          style={{
            display: "flex",
            alignItems: "baseline",
            gap: 5,
            minWidth: 0,
            fontSize: "var(--fs-meta)",
            fontWeight: workspace || kind === "ssh" ? 650 : 600,
            fontFamily: "var(--font-mono)",
            color: workspace || kind === "ssh" ? "var(--c-text-5)" : "var(--c-text-3)",
            letterSpacing: workspace || kind === "ssh" ? "0.02em" : undefined,
            textAlign: "left",
          }}
        >
          <span className="dir-group-header-span">
            {kind === "ssh" ? label : workspace ? workspace.repositoryName : label}
          </span>
        </span>
        {workspace && (
          <span className="dir-group-header-span-2">
            <span aria-hidden="true" className="dir-group-header-span-3">└</span>
            {workspace.worktreeName !== groupName && (
              <span className="dir-group-header-span-4">{workspace.worktreeName}</span>
            )}
            <span className="dir-group-header-span-5">
              {workspace.detached ? t("workspace.detached_short") : workspace.branch}
            </span>
            {(workspace.ahead ?? 0) > 0 && <span className="dir-group-header-span-6">↑{workspace.ahead}</span>}
            {(workspace.behind ?? 0) > 0 && <span className="dir-group-header-span-6">↓{workspace.behind}</span>}
            <span aria-hidden="true" style={{ width: 5, height: 5, borderRadius: "50%", background: !workspace.available ? "var(--c-error)" : workspace.dirtyFiles === undefined ? "var(--c-text-6)" : workspace.dirtyFiles > 0 ? "var(--c-warning)" : "var(--c-success)", flexShrink: 0 }} />
          </span>
        )}
      </span>
      <SessionCueDot cue={cue} />
      <span
        title={t("workspace.group_counts", { sessions: String(count), agents: String(agentCount) })}
        className="dir-group-header-span-7"
      >
        {agentCount > 0 ? `${count} · ${t("workspace.agent_count_short", { count: agentCount })}` : count}
      </span>
    </>
  );

  return (
    <div
      className="dir-group-header"
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      role="group"
      aria-label={`${kind === "ssh" ? `${label}, ${t("workspace.ssh")}` : pathTitle}, ${t("workspace.group_counts", { sessions: String(count), agents: String(agentCount) })}`}
      // The collapse button is the tab stop when present; key events still
      // bubble here for the keyboard context menu.
      tabIndex={onToggleCollapse ? undefined : 0}
      style={{
        display: "flex",
        flexDirection: "column",
        padding: "5px 9px",
      }}
    >
      <div className="dir-group-header-div">
      {/* 折叠切换用真实 button（容器不再 role=button 嵌套按钮），
          aria-expanded 播报折叠状态 */}
      {onToggleCollapse ? (
        <Tooltip
          label={collapsed ? t("dir_group.expand_named", { name: groupName }) : t("dir_group.collapse_named", { name: groupName })}
          style={{ flex: 1, minWidth: 0 }}
        >
        <button
          type="button"
          className="dir-group-toggle dir-group-header-button"
          onClick={onToggleCollapse}
          aria-expanded={!collapsed}
          aria-label={collapsed ? t("dir_group.expand_named", { name: groupName }) : t("dir_group.collapse_named", { name: groupName })}
          
        >
          {headerContent}
        </button>
        </Tooltip>
      ) : (
        <div className="dir-group-header-div-2">
          {headerContent}
        </div>
      )}
      {onNewTerminal && (
        <Tooltip label={newTerminalLabel}>
        <button
          type="button"
          className="dir-group-add hover-bg dir-group-header-button-2"
          onClick={(e) => { e.stopPropagation(); onNewTerminal(); }}
          aria-label={newTerminalLabel}
          
        >
          <Icon icon={Plus} size={12} weight="bold" />
        </button>
        </Tooltip>
      )}
      {onCloseAll && (
        <Tooltip label={closeAllTitle}>
        <button
          type="button"
          className="dir-group-close hover-close"
          data-confirm={confirmClose || undefined}
          onClick={(e) => { e.stopPropagation(); onCloseAll(); }}
          aria-label={closeAllTitle}
          style={{
            width: 24,
            height: 24,
            margin: -3,
            borderRadius: "var(--r-badge-sm)",
            border: "none",
            background: "transparent",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            color: confirmClose ? "var(--c-error)" : "var(--c-text-5)",
            padding: 0,
          }}
        >
          <CloseIcon size={12} strokeWidth={2.5} />
        </button>
        </Tooltip>
      )}
      </div>
      {confirmClose && (
        <DestructiveConfirmNotice confirmedAt={confirmCloseAt} label={t("session.close.all_running_hint")} />
      )}
    </div>
  );
}
