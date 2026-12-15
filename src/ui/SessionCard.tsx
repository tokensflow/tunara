import { memo, useEffect, useState, useRef, useCallback } from "react";
import { type Session, type TerminalProgress, deriveTitle } from "./types";
import { autoSessionTitle, autoTitleCollides } from "@/modules/session/default-title";
import { getAgentCircleStyle, getAgentIcon } from "./agents";
import { sessionDisplayRunState } from "@/modules/terminal/lib/agent-lifecycle";
import { sessionCue } from "@/modules/session/session-attention";
import { sidebarActivityLabel, sidebarCwdLabel, CONNECTION_TONE_COLORS, sshCardConnectionPhase, sshConnectionPhaseTone, sshEndpointLabel } from "@/modules/session/sidebar-groups";
import { sessionTerminalMultiplexer, terminalMultiplexerLabel } from "@/modules/session/terminal-multiplexer";
import { statusMultiplexer } from "@/modules/session/multiplexer-status";
import { useMultiplexerSummary } from "@/state/multiplexer-status";
import { SessionCueDot } from "./SessionCueDot";
import { useSessionsStore } from "@/state/sessions";
import { useUIStore } from "@/state/ui";
import { useT } from "@/modules/i18n";
import { dedupeConsecutiveLabelParts } from "./lib/accessible-label";
import { formatShortcut } from "./formatShortcut";
import { CloseIcon } from "./shared";
import { Icon, PushPin, SquareSplitHorizontal, Terminal } from "@/ui/icons";
import { splitLayoutHasSession } from "@/modules/session/split-layout";
import { DestructiveConfirmNotice } from "./shared";
import { Tooltip } from "./Tooltip";
import { useContextMenuTrigger } from "./overlays/context-menu-trigger";
import { isFixedTerminalMenuEvent } from "@/modules/config/keybindings";

function SessionIcon({ session }: { session: Session }) {
  const size = 24;
  const cue = sessionCue(session);

  if (session.agent) {
    const style = getAgentCircleStyle(session.agent);
    const Icon = getAgentIcon(session.agent);
    return (
      <div className="session-icon-div" data-kind="agent" style={{ "--session-icon-color": style.color } as React.CSSProperties}>
        <div
          style={{
            width: size,
            height: size,
            color: style.color,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {Icon ? <Icon size={size} /> : (
            <span className="session-icon-span">
              {session.agent.charAt(0)}
            </span>
          )}
        </div>
        <SessionCueDot cue={cue} overlay runState={sessionDisplayRunState(session)} />
      </div>
    );
  }

  return (
    <div className="session-icon-div" data-kind={session.remote ? "ssh" : "local"}>
      <div className="session-terminal-icon">
        <Icon icon={Terminal} size={16} />
      </div>
      <SessionCueDot cue={cue} overlay runState={sessionDisplayRunState(session)} />
    </div>
  );
}

function TerminalProgressBar({ progress }: { progress: TerminalProgress }) {
  const t = useT();
  const color = progress.state === "error"
    ? "var(--c-error)"
    : progress.state === "warning"
      ? "var(--c-warning)"
      : "var(--c-accent)";
  const indeterminate = progress.state === "indeterminate";
  const hasValue = progress.value !== undefined;
  const width = indeterminate ? "38%" : hasValue ? `${progress.value}%` : "100%";
  const statusLabel = progress.state === "error"
    ? t("session.progress.error")
    : progress.state === "warning"
      ? t("session.progress.warning")
      : t("session.progress.running");
  const progressLabel = hasValue ? t("session.progress.value", { value: progress.value! }) : statusLabel;
  return (
    <div
      role="progressbar"
      aria-label={progressLabel}
      aria-valuemin={hasValue && !indeterminate ? 0 : undefined}
      aria-valuemax={hasValue && !indeterminate ? 100 : undefined}
      aria-valuenow={hasValue && !indeterminate ? progress.value : undefined}
      title={progressLabel}
      className="terminal-progress-bar-div"
    >
      <span
        style={{
          display: "block",
          width,
          minWidth: indeterminate ? undefined : 2,
          height: "100%",
          borderRadius: "var(--r-pill)",
          background: color,
        }}
      />
    </div>
  );
}

// ── SessionCard 主组件 ──

interface SessionCardProps {
  session: Session;
  active: boolean;
  confirmCloseAt?: number;
  tabIndex?: number;
  onSelect: (id: string) => void;
  onClose?: (id: string) => void;
  onRename?: (id: string, name: string) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLElement>, id: string) => void;
  onContextMenu?: (e: React.MouseEvent, session: Session) => void;
}

function SessionCardImpl({ session, active, confirmCloseAt = 0, tabIndex, onSelect, onClose, onRename, onKeyDown, onContextMenu }: SessionCardProps) {
  const confirmClose = confirmCloseAt > 0;
  // Subscribe to language changes used by labels and default session titles;
  // this card is memoized.
  const t = useT();
  const closeSessionShortcut = useUIStore((s) => s.keybindings.closeSession);
  // Unsaved reader draft is user intent (like pinned), not agent state — it
  // sits beside the title, never in the single status-dot slot.
  const readerDirty = useUIStore((s) => s.readers[session.id]?.dirty === true);
  const inSplit = useUIStore((s) => Boolean(s.split.root) && splitLayoutHasSession(s.split, session.id));
  const closeLabel = `${t("session.close.title")} ${formatShortcut(closeSessionShortcut)}`;
  const displayRunState = sessionDisplayRunState(session);
  const lifecycleLabel = session.agentActivity === "waiting_confirmation"
    ? t("agent.status.waiting_confirmation")
    : t(`sidebar.session.status.${displayRunState}`);
  const multiplexer = sessionTerminalMultiplexer(session);
  const paneSummary = useMultiplexerSummary(!session.remote && statusMultiplexer(multiplexer) ? session.id : null);
  const loginShell = useUIStore((s) => s.loginShell);
  const numbered = useSessionsStore((s) => autoTitleCollides(session, s.sessions, { loginShell }));
  const titleContext = { loginShell, focusedCwd: paneSummary?.focusedCwd, numbered };
  const { primary, isCommand, subtitle } = deriveTitle(session, titleContext);
  // An automatic title already names the directory, the program and the
  // multiplexer, so the second line and the badge only repeat them for a
  // renamed terminal. Local cwds are also the group heading.
  const autoTitled = !session.customTitle && primary === autoSessionTitle(session, titleContext);
  const activity = multiplexer || autoTitled ? "" : sidebarActivityLabel(session);
  const cwdLabel = session.remote && !autoTitled ? sidebarCwdLabel(session) : "";
  const multiplexerStatus = !multiplexer ? ""
    : paneSummary?.blocked ? t("sidebar.session.multiplexer.herdr_blocked", { count: paneSummary.blocked })
      : paneSummary?.working ? t("sidebar.session.multiplexer.herdr_working", { count: paneSummary.working })
        : paneSummary?.running ? t("sidebar.session.multiplexer.agents_running", { count: paneSummary.running })
          : "";
  const multiplexerLabel = !multiplexer ? ""
    : autoTitled ? multiplexerStatus
      : [terminalMultiplexerLabel(multiplexer), multiplexerStatus].filter(Boolean).join(" · ");
  const multiplexerHint = !multiplexer ? ""
    : paneSummary && multiplexer === "herdr" ? t("sidebar.session.multiplexer.herdr_summary", { blocked: paneSummary.blocked, working: paneSummary.working, done: paneSummary.done, cwd: paneSummary.focusedCwd ?? "—" })
      : paneSummary ? t("sidebar.session.multiplexer.pane_summary", { name: terminalMultiplexerLabel(multiplexer), count: paneSummary.running, cwd: paneSummary.focusedCwd ?? "—" })
        : t("sidebar.session.multiplexer.hint", { name: terminalMultiplexerLabel(multiplexer) });
  // Pane status for a multiplexer tab. A renamed card keeps it beside the
  // title; an automatic title already names the multiplexer and is longer,
  // so the status moves to the free second line instead of truncating it.
  const multiplexerBadge = multiplexerLabel ? (
    <span
      data-multiplexer={multiplexer}
      data-herdr-blocked={paneSummary?.blocked ? "true" : undefined}
      title={multiplexerHint}
      className="session-card-meta-badge"
      style={paneSummary?.blocked ? { color: "var(--c-warning-text)", background: "var(--c-warning-bg)", borderColor: "transparent" } : undefined}
    >
      {multiplexerLabel}
    </span>
  ) : null;
  const connectionPhase = sshCardConnectionPhase(session);
  const connectionTone = connectionPhase ? sshConnectionPhaseTone(connectionPhase) : null;
  const accessibleLabel = dedupeConsecutiveLabelParts([
    primary,
    lifecycleLabel,
    connectionPhase ? t(`connection.phase.${connectionPhase}`) : "",
    multiplexerHint,
    session.unread ? t("sidebar.session.unread") : "",
    readerDirty ? t("sidebar.session.unsaved") : "",
    session.remote ? `${t("sidebar.session.remote")}, ${sshEndpointLabel(session.remote)}` : t("sidebar.session.local"),
  ]).join(", ");
  const detailTitle = [session.dir, subtitle, session.lastCommand, session.shellTitle, multiplexerHint]
    .filter(Boolean)
    .join(" · ");

  const renamingSessionId = useSessionsStore((s) => s.renamingSessionId);
  const isRenaming = renamingSessionId === session.id;
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const selectRef = useRef<HTMLButtonElement>(null);
  const touchMenu = useContextMenuTrigger<HTMLButtonElement>({
    disabled: editing || !onContextMenu,
    onOpen: ({ x, y }) => {
      selectRef.current?.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        clientX: x,
        clientY: y,
      }));
    },
  });

  useEffect(() => {
    if (isRenaming && !editing) {
      setEditValue(session.customTitle ?? primary);
      setEditing(true);
    }
  }, [isRenaming, editing, session.customTitle, primary]);

  const startRename = useCallback(() => {
    if (!onRename) return;
    setEditValue(session.customTitle ?? primary);
    setEditing(true);
  }, [onRename, session.customTitle, primary]);

  const commitRename = useCallback(() => {
    const trimmed = editValue.trim();
    if (trimmed && trimmed !== primary) {
      onRename?.(session.id, trimmed);
    } else if (!trimmed) {
      onRename?.(session.id, "");
    }
    setEditing(false);
    useSessionsStore.getState().stopRenaming();
  }, [editValue, primary, onRename, session.id]);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const handleClose = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    if (!onClose) return;
    onClose(session.id);
  };

  const handleClick = () => onSelect(session.id);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!editing && isFixedTerminalMenuEvent(e)) {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      e.currentTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: rect.left + 8, clientY: rect.top + rect.height / 2 }));
      return;
    }
    if (!editing && onRename && e.key === "F2") {
      e.preventDefault();
      startRename();
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(session.id);
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && onClose) {
      e.preventDefault();
      onClose(session.id);
      return;
    }
    onKeyDown?.(e, session.id);
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    onContextMenu?.(e, session);
  };

  return (
    <div
      data-session-card-id={session.id}
      onContextMenu={handleContextMenu}
      className="session-card session-card-impl-div"
      
    >

      {!editing && (
        <button
          ref={selectRef}
          type="button"
          tabIndex={tabIndex ?? 0}
          aria-current={active ? "page" : undefined}
          aria-label={accessibleLabel}
          title={detailTitle || undefined}
          onClick={handleClick}
          onClickCapture={touchMenu.onClickCapture}
          onPointerDown={touchMenu.onPointerDown}
          onPointerMove={touchMenu.onPointerMove}
          onPointerUp={touchMenu.onPointerUp}
          onPointerCancel={touchMenu.onPointerCancel}
          // The overlay button covers the whole card, so the title's own
          // dblclick never fires — rename must be triggered from here.
          onDoubleClick={onRename ? () => startRename() : undefined}
          onKeyDown={handleKeyDown}
          className="session-card-select"
          // cursor 继承外层 wrapper（grab / grabbing / pointer），不再固定 pointer 盖掉拖拽光标
        />
      )}

      {onClose && (
        <Tooltip
          label={confirmClose ? t("destructive.confirm_again.close") : closeLabel}
          style={{ position: "absolute", top: 6, right: 6, zIndex: 2 }}
        >
        <button
          type="button"
          tabIndex={0}
          aria-label={confirmClose ? t("destructive.confirm_again.close") : closeLabel}
          onClick={handleClose}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              handleClose(e);
            }
          }}
          className="session-card-close hover-close"
          data-confirm={confirmClose ? "true" : undefined}
          style={{ color: confirmClose ? "var(--c-error)" : "var(--c-text-5)" }}
        >
          <CloseIcon size={11} strokeWidth={2.5} />
        </button>
        </Tooltip>
      )}

      <div className="session-card-content" style={{ pointerEvents: editing ? "auto" : "none" }}>
        <SessionIcon session={session} />

        <div className="session-card-impl-div-2">
          {/* 行1: 标题；置顶是用户意图不是状态，视觉降到最低 */}
          <div className="session-card-impl-div-3">
            {session.pinned && (
              <span title={t("sidebar.session.pinned")} aria-label={t("sidebar.session.pinned")} className="session-card-impl-span"><Icon icon={PushPin} size={11} weight="bold" /></span>
            )}
            {inSplit && (
              <span title={t("sidebar.session.in_split")} aria-label={t("sidebar.session.in_split")} className="session-card-split-badge"><Icon icon={SquareSplitHorizontal} size={11} /></span>
            )}
            {editing ? (
              <input
                className="ui-native-control session-card-impl-input"
                ref={inputRef}
                value={editValue}
                aria-label={t("sidebar.session.rename")}
                onChange={(e) => setEditValue(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) {
                    e.stopPropagation();
                    return;
                  }
                  if (e.key === "Enter") commitRename();
                  if (e.key === "Escape") {
                    setEditValue(session.customTitle ?? primary);
                    setEditing(false);
                    useSessionsStore.getState().stopRenaming();
                  }
                  e.stopPropagation();
                }}
                onClick={(e) => e.stopPropagation()}
                
              />
            ) : (
              <span
                onDoubleClick={(e) => { e.stopPropagation(); startRename(); }}
                className="session-card-title"
                style={{
                  fontWeight: session.unread ? 700 : active ? 600 : 500,
                  fontFamily: isCommand ? "var(--font-mono)" : "var(--font-ui)",
                }}
              >
                {primary}
              </span>
            )}
            {readerDirty && (
              <span
                title={t("sidebar.session.unsaved")}
                aria-label={t("sidebar.session.unsaved")}
                className="session-card-impl-span-2"
              >
                ●
              </span>
            )}
            {!autoTitled && multiplexerBadge}
            {connectionPhase && connectionTone && (
              <span
                className="session-card-meta-badge session-card-connection"
                style={{
                  ...CONNECTION_TONE_COLORS[connectionTone],
                }}
              >
                {t(`connection.phase.${connectionPhase}`)}
              </span>
            )}
          </div>

          {autoTitled && multiplexerBadge && (
            <div className="session-card-impl-div-4">{multiplexerBadge}</div>
          )}
          {(cwdLabel || activity) && (
            <div className="session-card-impl-div-4">
              {cwdLabel && (
                <span className="session-card-impl-span-4">
                  {cwdLabel}
                </span>
              )}
              {activity && (
                <span data-session-activity className="session-card-impl-span-5">
                  {cwdLabel ? `· ${activity}` : activity}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {confirmClose && (
        <DestructiveConfirmNotice confirmedAt={confirmCloseAt} label={t("session.close.running_hint")} />
      )}

      {session.terminalProgress && <TerminalProgressBar progress={session.terminalProgress} />}
    </div>
  );
}

// Memoized: callbacks are generic (take sessionId), so their identity is
// stable across Sidebar re-renders. A card only re-renders when its own
// data props (session/active/confirmCloseAt/tabIndex) actually change.
export const SessionCard = memo(SessionCardImpl);
