import { useEffect, useRef, useState } from "react";
import { useSessionsStore } from "@/state/sessions";
import { useUIStore } from "@/state/ui";
import { useT } from "@/modules/i18n";
import { safeSshFailure, SSH_DISCONNECTED_EXIT_CODE } from "@/modules/terminal/lib/pty-bridge";
import { type Session } from "./types";
import { AccentActionButton, RestartIcon } from "./lib/ui-primitives";
import { StatusDot } from "./shared";
import { connectionDiagnostic, type ConnectionPhase } from "@/modules/terminal/lib/connection-state";
import { copyText } from "./lib/clipboard";
import { diagnosticReportText } from "@/modules/ssh/diagnostics-bridge";
import { enableSavedHostAutoReconnect } from "@/modules/ssh/save-successful-host";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { DotsThree, Icon } from "./icons";
import { useSessionRemediationAction } from "./SessionRemediationNotice";
import { motionDurationMs } from "./lib/motion";

/**
 * banner 挂载时：把焦点从死终端的 xterm textarea 挪到 banner 主操作按钮
 * （重启/重连），键盘用户不用 Tab 完整圈终端才能到达动作。
 */
/** Spawn a fresh local terminal in the dead session's cwd and drop the dead
 * one. The dead session is activated first so the replacement takes over its
 * split pane instead of whichever pane happened to be active. */
function restartLocalInPlace(session: Session) {
  const store = useSessionsStore.getState();
  store.setActive(session.id);
  store.newTerminalInDir(session.dir);
  store.closeSession(session.id);
}

function useFocusPrimaryActionOnMount() {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const scope = root.closest("[data-terminal-session-id]");
    const focused = document.activeElement;
    // An inactive split can fail while the user is typing elsewhere. Move
    // focus only when it was already inside this terminal's dead textarea.
    if (!scope || !(focused instanceof HTMLTextAreaElement) || !scope.contains(focused)) return;
    focused.blur();
    const buttons = root.querySelectorAll<HTMLElement>("button");
    buttons[buttons.length - 1]?.focus();
  }, []);
  return rootRef;
}

function RecoveryActions({ session, disconnected, changeSettings, messageWrap }: {
  session: Session;
  disconnected: boolean;
  changeSettings: () => void;
  messageWrap: boolean;
}) {
  const t = useT();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const copy = async () => {
    const ok = await copyText(session.remote ? diagnosticReportText(session.id) : connectionDiagnostic({
      sessionId: session.id,
      evidence: session.connection,
    }));
    useUIStore.getState().addToast({
      sessionId: session.id,
      title: ok ? t("connection.diagnostics.copied") : t("toast.copy_error"),
      subtitle: "",
      variant: ok ? "success" : "error",
    });
  };
  const enable = () => {
    const remote = session.remote;
    if (!remote) return;
    const next = { ...remote, autoReconnect: true };
    useSessionsStore.getState().updateSession(session.id, { remote: next });
    void enableSavedHostAutoReconnect(next);
    useUIStore.getState().addToast({ sessionId: session.id, title: t("terminal.exited.auto_reconnect_enabled"), subtitle: "", variant: "success" });
  };
  const items: MenuItem[] = [];
  if (session.remote) items.push({ label: t("terminal.exited.change_settings"), action: changeSettings });
  if (session.remote || messageWrap) items.push({ label: t("connection.diagnostics.copy"), action: copy });
  if (disconnected && !session.remote?.autoReconnect) items.push({ label: t("terminal.exited.enable_auto_reconnect"), action: enable });
  items.push({ label: t("common.close_session"), action: () => useSessionsStore.getState().closeSession(session.id), icon: "close" });
  return (
    <>
      {items.map((item) => (
        <button key={item.label} type="button" className="hover-bg pane-recovery-bar__secondary" onClick={item.action}
          style={{ border: item.icon === "close" ? "1px solid var(--c-border-1)" : "none", background: "transparent", color: "var(--c-text-3)", cursor: "pointer", fontSize: "var(--fs-meta)", padding: "4px 6px", borderRadius: "var(--r-btn)", flexShrink: 0, whiteSpace: "nowrap" }}>
          {item.label}
        </button>
      ))}
      {session.remote && (
        <button type="button" className="ui-button pane-recovery-bar__more" aria-haspopup="menu" aria-expanded={!!menu}
          aria-label={t("common.more_actions")} title={t("common.more_actions")}
          onClick={(event) => {
            const { left, bottom } = event.currentTarget.getBoundingClientRect();
            setMenu({ x: left, y: bottom });
          }}>
          <Icon icon={DotsThree} size={16} />
        </button>
      )}
      {menu && <ContextMenu items={items} position={menu} onClose={() => setMenu(null)} />}
    </>
  );
}

/**
 * Shared pane-bar layout for dead terminals. The
 * primary action must stay the last button: pane activation and attention
 * reveal focus the last button inside the `[role="alert"]` bar.
 */
function PaneRecoveryBar({ session, role, tone, label, disconnected = false, messageWrap = false, primary }: {
  session: Session;
  role: "alert" | "status";
  tone: string;
  label: string;
  disconnected?: boolean;
  messageWrap?: boolean;
  primary: string;
}) {
  const rootRef = useFocusPrimaryActionOnMount();
  const action = useSessionRemediationAction(session);
  const actionLabel = action.label ?? primary;
  const { remote } = session;
  return (
    <div
      ref={rootRef}
      role={role}
      aria-atomic="true"
      data-pane-recovery-bar
      data-ssh-recovery={remote ? "true" : undefined}
      className={messageWrap ? "pane-recovery-bar--wrap" : undefined}
      style={{
        position: "absolute",
        left: 8,
        right: 8,
        bottom: 8,
        background: "var(--c-bg-1)",
        border: "1px solid var(--c-border-1)",
        borderRadius: "var(--r-btn)",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        padding: "6px 10px",
        columnGap: 12,
        rowGap: 6,
        boxShadow: "var(--shadow-card)",
        animation: "statusBarSlideIn var(--dur-base) var(--ease-out)",
        zIndex: 5,
      }}
    >
      <div className="pane-recovery-bar__message" style={{ display: "flex", alignItems: "center", gap: 8, flex: "1 1 12em", minWidth: 0 }}>
        <StatusDot size="md" tone={tone} />
        {remote && (
          <div className="pane-recovery-bar__host" data-remediation-kind={action.remediation?.kind}>
            {remote.hostLabel && <strong>{remote.hostLabel}</strong>}
            <span>{remote.user}@<wbr />{remote.host}<wbr /><bdi style={{ whiteSpace: "nowrap" }}>:{remote.port}</bdi></span>
          </div>
        )}
        <span
          className="pane-recovery-bar__reason"
          title={label}
          style={{
            fontSize: "var(--fs-meta)",
            color: "var(--c-text-2)",
            lineHeight: "16px",
            overflow: "hidden",
            textOverflow: messageWrap ? undefined : "ellipsis",
            whiteSpace: messageWrap ? "normal" : "nowrap",
            display: messageWrap ? "-webkit-box" : undefined,
            WebkitLineClamp: messageWrap ? 2 : undefined,
            WebkitBoxOrient: messageWrap ? "vertical" : undefined,
            flex: "1 1 auto",
            minWidth: 0,
          }}
        >
          {label}
        </span>
      </div>
      <div
        className="pane-recovery-bar__actions"
        style={{ display: "flex", flexWrap: messageWrap ? "nowrap" : "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8, marginLeft: "auto" }}
      >
        <RecoveryActions session={session} disconnected={disconnected} messageWrap={messageWrap} changeSettings={action.changeSettings} />
        <AccentActionButton onClick={remote ? action.run : () => restartLocalInPlace(session)} title={actionLabel} ariaLabel={actionLabel} disabled={action.retrying}>
          <RestartIcon size={10} />
          {actionLabel}
        </AccentActionButton>
      </div>
    </div>
  );
}

interface TerminalExitBannerProps {
  session: Session;
  exitCode: number;
}

/**
 * Shown once after a restored terminal becomes ready; history is not a live
 * process. Rendered in the pane's flex column (not over the canvas) so the
 * terminal shrinks and refits instead of hiding a full-screen TUI's bottom rows.
 */
export function RestoredHistoryNotice({ remote, onDismiss }: { remote: boolean; onDismiss: (automatic?: boolean) => void }) {
  const t = useT();
  const [exiting, setExiting] = useState(false);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  useEffect(() => {
    const timer = setTimeout(() => setExiting(true), motionDurationMs("--dur-toast", 4_000));
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!exiting) return;
    const timer = setTimeout(() => dismissRef.current(true), motionDurationMs("--dur-base", 160));
    return () => clearTimeout(timer);
  }, [exiting]);
  const label = t(remote ? "terminal.history.remote_ready" : "terminal.history.local_ready");
  return (
    <div role="status" data-restored-history-notice data-exiting={exiting ? "true" : undefined} style={{ flexShrink: 0, margin: "0 8px 8px", display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", border: "1px solid var(--c-border-1)", borderRadius: "var(--r-btn)", background: "var(--c-bg-1)", color: "var(--c-text-4)", fontSize: "var(--fs-secondary)" }}>
      <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{label}</span>
      <button type="button" className="ui-button" onClick={() => onDismiss()} style={{ flexShrink: 0, whiteSpace: "nowrap" }}>{t("common.done")}</button>
    </div>
  );
}

/**
 * Overlay shown after the PTY process exits. Without it the terminal is a dead
 * pane with a single grey "[process exited: N]" line and no obvious next step.
 * Offers "Restart in this directory" (local) / "Reconnect" (remote). Replacing
 * the session in place keeps the sidebar grouping and split layout stable.
 * A pending SSH remediation owns the single primary action; its notice only
 * adds context so the bar never shows two "Reconnect" buttons.
 */
export function TerminalExitBanner({ session, exitCode }: TerminalExitBannerProps) {
  const t = useT();
  const isRemote = !!session.remote;

  const disconnected = isRemote && exitCode === SSH_DISCONNECTED_EXIT_CODE;
  const tone = disconnected
    ? "var(--c-warning)"
    : exitCode === 0
      ? (isRemote ? "var(--c-text-5)" : "var(--c-success)")
      : "var(--c-error)";
  const label = disconnected
    ? t("terminal.exited.disconnected")
    : exitCode === 0
      ? t("terminal.exited.ok")
      : t("terminal.exited.failed", { code: exitCode });
  const reason = session.connection?.reason;
  const detail = reason && reason !== "pty" && reason !== "cancelled" ? t(`ssh.fail.${reason}`) : undefined;
  const visibleLabel = disconnected
    ? [label, detail, t("terminal.exited.history_readonly")].filter(Boolean).join(" · ")
    : label;
  const actionLabel = isRemote
    ? disconnected ? t("common.reconnect") : t("terminal.exited.open_new_shell")
    : t("terminal.exited.restart");

  return (
    <PaneRecoveryBar
      session={session}
      role={disconnected || exitCode !== 0 ? "alert" : "status"}
      tone={tone}
      label={visibleLabel}
      disconnected={disconnected}
      primary={actionLabel}
    />
  );
}

interface PtyErrorBannerProps {
  session: Session;
  error: string;
  /** Raw ssh_open error; when present the detail is localized at render time. */
  failure?: unknown;
}

/**
 * Banner shown when a local PTY or SSH open fails. Retry reuses stored
 * non-secret SSH parameters when they are sufficient for an in-place reconnect.
 */
export function PtyErrorBanner({ session, error, failure }: PtyErrorBannerProps) {
  const t = useT();
  const isRemote = !!session.remote;
  const title = isRemote ? t("ssh.error.title") : t("pty.error.title");
  // Re-derive the SSH failure text from the raw error so a language switch
  // after the failure does not leave the detail in the previous language.
  const detail = isRemote ? (failure !== undefined ? safeSshFailure(failure).message : error) : t("pty.error.subtitle");
  const phase: string | undefined = session.connection?.failedAtPhase;
  const phaseLabel = phase ? t(`connection.failedAt.${phase === "auth" ? "authenticating" : phase}`) : "";
  const summary = phaseLabel ? `${title} · ${phaseLabel} · ${detail}` : `${title} · ${detail}`;

  return (
    <PaneRecoveryBar
      session={session}
      role="alert"
      tone="var(--c-error)"
      label={summary}
      primary={t("common.retry")}
      messageWrap
    />
  );
}

/**
 * Lightweight "connecting" overlay shown between session creation and PTY
 * open (B4). SSH handshakes can take a few seconds; without this the terminal
 * pane is blank with no signal. Lifted out of TerminalView to keep that file
 * under its regression-tested line budget.
 */
export function ConnectingOverlay({
  phase,
  onCancel,
}: {
  phase?: ConnectionPhase;
  onCancel?: () => void;
}) {
  const t = useT();
  const label = t(`connection.phase.${phase ?? "connecting"}`);
  const cancelLabel = t("common.close_session");
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        pointerEvents: onCancel ? "auto" : "none",
        // 半透明：让快照恢复中的终端内容透出来，连接过程不再是一块死白
        background: "color-mix(in srgb, var(--terminal-canvas-bg, var(--c-bg-white)) 78%, transparent)",
        animation: "fadeIn var(--dur-base) var(--ease-out)",
        zIndex: 4,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
        <StatusDot size="md" tone="var(--c-accent)" pulse />
        <span style={{ fontSize: "var(--fs-secondary)", color: "var(--c-text-5)", fontFamily: "var(--font-mono)" }}>
          {label}
        </span>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="hover-accent-bg"
            style={{
              marginTop: 4,
              padding: "4px 12px",
              borderRadius: "var(--r-btn)",
              border: "1px solid var(--c-accent-border)",
              background: "var(--c-accent-bg-soft)",
              color: "var(--c-accent-text)",
              fontSize: "var(--fs-secondary)",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {cancelLabel}
          </button>
        )}
      </div>
    </div>
  );
}
