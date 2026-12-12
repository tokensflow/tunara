import { useState } from "react";
import { retrySshSessionInPlace, sshRetryNeedsDialog } from "@/modules/ssh/manual-reconnect";
import { remediationForSession, remediationIsCurrent } from "@/modules/terminal/lib/connection-state";
import { useT } from "@/modules/i18n";
import { useSessionsStore } from "@/state/sessions";
import { useUIStore } from "@/state/ui";
import { reconnectPrefillFromSession, type Session } from "./types";
import { AccentActionButton } from "./lib/ui-primitives";

/**
 * Generation-scoped remediation action. Terminal recovery bars use it as their
 * single primary button instead of rendering a second "Reconnect" beside it.
 */
export function useSessionRemediationAction(session: Session) {
  const t = useT();
  const remediation = remediationForSession(session);
  const [retrying, setRetrying] = useState(false);
  const recover = (edit: boolean) => {
    const latest = useSessionsStore.getState().sessions.find((candidate) => candidate.id === session.id);
    if (!latest?.remote || (remediation && !remediationIsCurrent(latest, remediation))) {
      useUIStore.getState().addToast({
        sessionId: session.id,
        title: t("remediation.stale"),
        subtitle: t("remediation.stale_detail"),
        variant: "warning",
      });
      return;
    }
    if (edit || sshRetryNeedsDialog(latest)) {
      useUIStore.getState().openSshConnect(reconnectPrefillFromSession(latest));
      return;
    }
    setRetrying(true);
    void retrySshSessionInPlace(latest).then((result) => {
      if (result !== "reconnecting") setRetrying(false);
    });
  };
  return {
    remediation,
    label: retrying ? t("ssh.connecting") : remediation ? t(`remediation.${remediation.kind}.action`) : undefined,
    retrying,
    run: () => recover(false),
    changeSettings: () => recover(true),
  };
}

export function SessionRemediationNotice({ session, compact = false }: { session: Session; compact?: boolean }) {
  const t = useT();
  const action = useSessionRemediationAction(session);
  const { remediation } = action;
  if (!remediation) return null;

  const binding = remediation.source === "binding"
    ? `${remediation.binding.physicalPtyId} · ${remediation.binding.transportGeneration}`
    : `${t("remediation.source.pending_generation")} · ${remediation.lifecycle}`;
  const title = t(`remediation.${remediation.kind}.title`);
  // Compact notices sit inside one-line pane bars: truncate instead of letting
  // CJK titles break between arbitrary characters.
  const clip = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: compact ? "nowrap" : undefined } as const;
  return (
    <div
      role={compact ? undefined : "alert"}
      data-remediation-kind={remediation.kind}
      style={{
        display: "flex",
        flexDirection: compact ? "row" : "column",
        alignItems: compact ? "center" : "stretch",
        gap: compact ? 8 : 6,
        minWidth: 0,
        padding: compact ? 0 : 9,
        border: compact ? undefined : "1px solid var(--c-warning)",
        borderRadius: compact ? undefined : "var(--r-card)",
        color: "var(--c-text-2)",
        fontSize: "var(--fs-meta)",
      }}
    >
      <div className="session-remediation-notice-div" title={compact ? `${title} · ${remediation.endpoint}` : undefined}>
        <strong style={{ display: "block", ...clip }}>{title}</strong>
        <div style={{ fontFamily: "var(--font-mono)", ...clip }}>
          {compact
            ? remediation.endpoint
            : `${remediation.endpoint} · ${t("remediation.source.session", { session: remediation.sessionId })} · ${t("remediation.source.binding", { binding })}`}
        </div>
        {!compact && <div>{t("remediation.replacement_shell")}</div>}
      </div>
      <AccentActionButton onClick={action.run} disabled={action.retrying}>
        {action.label}
      </AccentActionButton>
    </div>
  );
}
