import { useMemo } from "react";
import type { Session } from "./types";
import { connectionNeedsYou, deriveAttentionRow, dockBadgeCount, nextAttentionSessionId } from "@/modules/session/session-attention";
import { herdrAttention, useMultiplexerStatusStore } from "@/state/multiplexer-status";
import { useUIStore } from "@/state/ui";
import { Tooltip } from "./Tooltip";
import { useT } from "@/modules/i18n";
import { revealSessionAttention } from "@/modules/terminal/lib/terminal-action-registry";
import { sessionDisplayTitle } from "@/modules/session/default-title";

interface AttentionRowProps {
  sessions: Session[];
  compact?: boolean;
  onSelectSession: (id: string) => void;
}

/**
 * Sidebar spine: at most one row, one fact, one action. Terracotta is
 * reserved for "needs you"; running is muted; nothing renders otherwise.
 */
export function AttentionRow({ sessions, onSelectSession, compact }: AttentionRowProps) {
  const t = useT();
  const shortcut = useUIStore((s) => s.keybindings.focusLatestAttention);
  const summaries = useMultiplexerStatusStore((s) => s.summaries);
  const herdr = useMemo(() => herdrAttention(sessions, summaries), [sessions, summaries]);
  const row = useMemo(() => deriveAttentionRow(sessions, herdr), [sessions, herdr]);

  if (!row.kind || (compact && row.kind !== "needs-you")) return null;

  const label = row.kind === "needs-you"
    ? t("attention.row.needs_you", { count: row.count })
    : t("attention.row.running", { count: row.count });
  const emphasized = row.kind === "needs-you";
  const targetId = nextAttentionSessionId(sessions, null, herdr)
    ?? (row.kind === "running" ? [...sessions].filter((s) => s.agentActivity === "running" || s.agentActivity === "starting").sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id : null);
  const target = sessions.find((s) => s.id === targetId);
  const herdrTarget = Boolean(herdr) && dockBadgeCount(sessions) === 0;
  const reason = target && emphasized ? herdrTarget ? t("attention.reason.herdr") : t(connectionNeedsYou(target)
    ? "attention.reason.connection" : target.agentActivity === "waiting_confirmation" ? "attention.reason.confirmation" : "attention.reason.failure") : "";
  const select = () => {
    if (!targetId) return;
    onSelectSession(targetId);
    revealSessionAttention(targetId);
  };
  if (compact) return (
    <Tooltip label={`${label} · ${reason}`} shortcut={shortcut}>
      <button type="button" className="titlebar-attention" onClick={select} aria-label={label} aria-description={reason}>{row.count}</button>
    </Tooltip>
  );

  return (
    <div className="attention-row-div">
      <button
        type="button"
        onClick={select}
        aria-label={label}
        aria-description={reason || undefined}
        title={target ? `${sessionDisplayTitle(target)} · ${reason || label}` : label}
        className="attention-row-button"
        data-kind={row.kind}
        style={{
          width: "100%",
          height: 30,
          border: "none",
          background: "transparent",
          display: "flex",
          alignItems: "center",
          padding: "0 8px 0 10px",
          cursor: "pointer",
          userSelect: "none",
          fontFamily: "var(--font-ui)",
          fontSize: "var(--fs-secondary)",
          fontWeight: emphasized ? 700 : 500,
          color: emphasized ? "var(--c-accent-text)" : "var(--c-text-5)",
          letterSpacing: emphasized ? "0.01em" : undefined,
        }}
      >
        <span className="attention-row-span">{label}</span>
        {reason && <span className="attention-row-span-2">{reason}</span>}
      </button>
    </div>
  );
}
