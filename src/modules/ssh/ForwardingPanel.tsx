import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { useT } from "@/modules/i18n";
import {
  ForwardingCommandError,
  listDynamicForwards,
  listLocalForwards,
  listRemoteForwards,
  startDynamicForward,
  startLocalForward,
  startRemoteForward,
  stopDynamicForward,
  stopLocalForward,
  stopRemoteForward,
  type DynamicForwardView,
  type ForwardingErrorCode,
  type LocalForwardView,
  type RemoteForwardView,
  FORWARD_STATUS_EVENT,
} from "@/modules/ssh/forwarding-bridge";
import type { SessionBindingV1 } from "@/modules/terminal/lib/pty-bridge";
import type { Session } from "@/ui/types";
import { SessionRemediationNotice } from "@/ui/SessionRemediationNotice";
import { copyText } from "@/ui/lib/clipboard";
import { PanelActionButton, PanelToolbar } from "@/ui/shared";
import { useUIStore } from "@/state/ui";

interface ForwardingPanelProps {
  binding: SessionBindingV1 | null;
  session: Session;
}

type FieldKey = "localPort" | "targetHost" | "targetPort";

const FORWARD_KINDS = ["local", "dynamic", "remote"] as const;

function parsePort(value: string, allowZero: boolean): number | null {
  if (!/^\d+$/.test(value)) return null;
  const port = Number(value);
  if (!Number.isInteger(port) || port > 65_535 || (!allowZero && port === 0)) return null;
  return port;
}

export function ForwardingPanel({ binding, session }: ForwardingPanelProps) {
  const t = useT();
  const formId = useId();
  const [kind, setKind] = useState<(typeof FORWARD_KINDS)[number]>("local");
  const [localPort, setLocalPort] = useState("0");
  const [targetHost, setTargetHost] = useState("");
  const [targetPort, setTargetPort] = useState("");
  const [recreateOnReconnect, setRecreateOnReconnect] = useState(false);
  const [localRules, setLocalRules] = useState<LocalForwardView[]>([]);
  const [dynamicRules, setDynamicRules] = useState<DynamicForwardView[]>([]);
  const [remoteRules, setRemoteRules] = useState<RemoteForwardView[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorCode, setErrorCode] = useState<ForwardingErrorCode | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, boolean>>>({});
  const bindingKey = binding
    ? `${binding.logicalSessionId}\0${binding.physicalPtyId}\0${binding.transportGeneration}`
    : "disconnected";
  const currentBindingKeyRef = useRef(bindingKey);
  currentBindingKeyRef.current = bindingKey;
  const requestEpochRef = useRef(0);
  const disposedRef = useRef(false);

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      requestEpochRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async () => {
    const requestEpoch = ++requestEpochRef.current;
    const requestBindingKey = bindingKey;
    const currentRequest = () => !disposedRef.current
      && requestEpochRef.current === requestEpoch
      && currentBindingKeyRef.current === requestBindingKey;
    if (!binding) {
      if (!currentRequest()) return;
      setLocalRules([]);
      setDynamicRules([]);
      setRemoteRules([]);
      setErrorCode(null);
      setLoading(false);
      return;
    }
    if (!currentRequest()) return;
    setLoading(true);
    setErrorCode(null);
    try {
      const [local, dynamic, remote] = await Promise.all([
        listLocalForwards(binding),
        listDynamicForwards(binding),
        listRemoteForwards(binding),
      ]);
      if (!currentRequest()) return;
      setLocalRules(local);
      setDynamicRules(dynamic);
      setRemoteRules(remote);
    } catch (error) {
      if (!currentRequest()) return;
      setErrorCode(error instanceof ForwardingCommandError ? error.code : "internal");
    } finally {
      if (currentRequest()) setLoading(false);
    }
  }, [binding, bindingKey]);

  useEffect(() => { void refresh(); }, [refresh]);

  // A forward whose target refuses connections reports it per connection.
  useEffect(() => {
    if (!binding) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void listen<string>(FORWARD_STATUS_EVENT, () => { void refresh(); })
      .then((fn) => { if (disposed) fn(); else unlisten = fn; })
      .catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, [binding, refresh]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!binding) return;
    const requestedLocalPort = parsePort(localPort, true);
    const requestedTargetPort = parsePort(targetPort, false);
    const nextFields: Partial<Record<FieldKey, boolean>> = {};
    if (requestedLocalPort === null) nextFields.localPort = true;
    if (kind === "local" && !targetHost.trim()) nextFields.targetHost = true;
    if ((kind === "local" || kind === "remote") && requestedTargetPort === null) nextFields.targetPort = true;
    if (Object.keys(nextFields).length > 0) {
      setFieldErrors(nextFields);
      setErrorCode(null);
      return;
    }
    setFieldErrors({});
    if (requestedLocalPort === null) return;
    if (kind !== "dynamic" && requestedTargetPort === null) return;
    const mutationEpoch = ++requestEpochRef.current;
    const mutationBindingKey = bindingKey;
    const currentMutation = () => !disposedRef.current
      && requestEpochRef.current === mutationEpoch
      && currentBindingKeyRef.current === mutationBindingKey;
    setLoading(true);
    setErrorCode(null);
    try {
      if (kind === "local") {
        await startLocalForward(binding, {
          localPort: requestedLocalPort,
          targetHost: targetHost.trim(),
          targetPort: requestedTargetPort!,
          recreateOnReconnect,
        });
      } else if (kind === "remote") {
        await startRemoteForward(binding, {
          remotePort: requestedLocalPort,
          localTargetPort: requestedTargetPort!,
          recreateOnReconnect,
        });
      } else {
        await startDynamicForward(binding, { localPort: requestedLocalPort, recreateOnReconnect });
      }
      if (!currentMutation()) return;
      setLocalPort("0");
      setTargetHost("");
      setTargetPort("");
      await refresh();
    } catch (error) {
      if (!currentMutation()) return;
      setErrorCode(error instanceof ForwardingCommandError ? error.code : "internal");
      setLoading(false);
    }
  };

  const stop = async (rule: LocalForwardView | DynamicForwardView | RemoteForwardView, ruleKind: "local" | "dynamic" | "remote") => {
    if (!binding) return;
    const mutationEpoch = ++requestEpochRef.current;
    const mutationBindingKey = bindingKey;
    const currentMutation = () => !disposedRef.current
      && requestEpochRef.current === mutationEpoch
      && currentBindingKeyRef.current === mutationBindingKey;
    setLoading(true);
    setErrorCode(null);
    try {
      await (ruleKind === "local"
        ? stopLocalForward(binding, rule.ruleId)
        : ruleKind === "remote"
          ? stopRemoteForward(binding, rule.ruleId)
          : stopDynamicForward(binding, rule.ruleId));
      if (!currentMutation()) return;
      await refresh();
    } catch (error) {
      if (!currentMutation()) return;
      setErrorCode(error instanceof ForwardingCommandError ? error.code : "internal");
      setLoading(false);
    }
  };

  const copyEndpoint = async (endpoint: string) => {
    const copied = await copyText(endpoint);
    useUIStore.getState().addToast({
      sessionId: session.id,
      title: t(copied ? "clipboard.copy_success" : "common.copy_failed"),
      subtitle: endpoint,
      variant: copied ? "success" : "error",
    });
  };

  const phase = session.connection?.phase;
  const fieldAlert = (key: FieldKey, messageKey: string) => fieldErrors[key]
    ? <div role="alert" className="forwarding-panel-div">{t(messageKey)}</div>
    : null;
  return (
    <section aria-labelledby="forwarding-title" className="forwarding-panel-section">
      <PanelToolbar titleId="forwarding-title" title={t("forwarding.title")}>
        <PanelActionButton onClick={() => { void refresh(); }} disabled={!binding || loading}>{t("common.refresh")}</PanelActionButton>
      </PanelToolbar>
      <div className="forwarding-panel-div-2">
      {(phase === "reconnecting" || phase === "needsUserAction") && (
        <div role={phase === "needsUserAction" ? "alert" : "status"} className="forwarding-panel-div-3">
          <strong>{t(phase === "reconnecting" ? "forwarding.reconnecting" : "forwarding.needs_action")}</strong>
          <div>{t("forwarding.replacement_shell")}</div>
          {phase === "needsUserAction" && <SessionRemediationNotice session={session} compact />}
        </div>
      )}
      {!binding && <p role="status">{t("forwarding.unavailable")}</p>}
      {errorCode && <div role="alert" className="forwarding-panel-div">{t(`forwarding.error.${errorCode}`)}</div>}
      {loading && <div role="status" className="forwarding-panel-p">{t("forwarding.loading")}</div>}
      <div className="forwarding-active-block">
        <h3 className="forwarding-panel-h3">
          {t("forwarding.active")}
          {localRules.length + dynamicRules.length + remoteRules.length > 0 && (
            <span className="forwarding-active-count">{localRules.length + dynamicRules.length + remoteRules.length}</span>
          )}
        </h3>
        {localRules.length + dynamicRules.length + remoteRules.length === 0 && !loading && <p className="forwarding-panel-p">{t("forwarding.empty")}</p>}
        <ul className="forwarding-panel-ul">
          {localRules.map((rule) => {
            const endpoint = `${rule.bindHost}:${rule.localPort}`;
            return (
            <li key={rule.ruleId} className="forwarding-panel-li">
              <div className="forwarding-rule-main">
                <strong>{t("forwarding.local")}</strong>
                <code>{endpoint} → {rule.targetHost}:{rule.targetPort}</code>
                <div className="forwarding-rule-meta">
                  <span>{rule.requestedLocalPort === 0 ? t("forwarding.ephemeral") : t("forwarding.requested", { port: rule.requestedLocalPort })}</span>
                  {rule.recreateOnReconnect && <span>{t("forwarding.recreate_badge")}</span>}
                </div>
              </div>
              <div className="forwarding-rule-actions">
                {rule.requestedLocalPort === 0 && (
                  <PanelActionButton onClick={() => { void copyEndpoint(endpoint); }} aria-label={t("forwarding.copy_endpoint", { endpoint })}>
                    {t("forwarding.copy")}
                  </PanelActionButton>
                )}
                <button type="button" className="ui-button ui-button--danger" onClick={() => { void stop(rule, "local"); }} disabled={loading}>{t("forwarding.stop")}</button>
              </div>
              {rule.lastFailure && (
                <div role="alert" className="forwarding-panel-div forwarding-rule-failure">
                  {t(`forwarding.failure.${rule.lastFailure.kind}`, { count: rule.lastFailure.count })}
                </div>
              )}
            </li>
            );
          })}
          {dynamicRules.map((rule) => {
            const endpoint = `${rule.bindHost}:${rule.localPort}`;
            return (
            <li key={rule.ruleId} className="forwarding-panel-li">
              <div className="forwarding-rule-main">
                <strong>{t("forwarding.dynamic")}</strong>
                <code>SOCKS5 {endpoint}</code>
                <div className="forwarding-rule-meta">
                  <span>{rule.requestedLocalPort === 0 ? t("forwarding.ephemeral") : t("forwarding.requested", { port: rule.requestedLocalPort })}</span>
                  {rule.recreateOnReconnect && <span>{t("forwarding.recreate_badge")}</span>}
                </div>
              </div>
              <div className="forwarding-rule-actions">
                {rule.requestedLocalPort === 0 && (
                  <PanelActionButton onClick={() => { void copyEndpoint(endpoint); }} aria-label={t("forwarding.copy_endpoint", { endpoint })}>
                    {t("forwarding.copy")}
                  </PanelActionButton>
                )}
                <button type="button" className="ui-button ui-button--danger" onClick={() => { void stop(rule, "dynamic"); }} disabled={loading}>{t("forwarding.stop")}</button>
              </div>
            </li>
            );
          })}
          {remoteRules.map((rule) => (
            <li key={rule.ruleId} className="forwarding-panel-li">
              <div className="forwarding-rule-main">
                <strong>{t("forwarding.remote")}</strong>
                <code>{rule.remoteBindHost}:{rule.remotePort} → {rule.localTargetHost}:{rule.localTargetPort}</code>
                <div className="forwarding-rule-meta">
                  <span>{rule.requestedRemotePort === 0 ? t("forwarding.ephemeral") : t("forwarding.requested", { port: rule.requestedRemotePort })}</span>
                  {rule.recreateOnReconnect && <span>{t("forwarding.recreate_badge")}</span>}
                </div>
              </div>
              <div className="forwarding-rule-actions">
                <button type="button" className="ui-button ui-button--danger" onClick={() => { void stop(rule, "remote"); }} disabled={loading}>{t("forwarding.stop")}</button>
              </div>
            </li>
          ))}
        </ul>
      </div>
      {binding && (
        <form id={formId} onSubmit={(event) => { void submit(event); }} className="forwarding-form">
          <fieldset className="ssh-connect-fieldset">
            <legend className="forwarding-field-label">{t("forwarding.kind")}</legend>
            <div role="radiogroup" aria-label={t("forwarding.kind")} className="forwarding-choice-list">
              {FORWARD_KINDS.map((option) => (
                <label key={option} className="hover-bg forwarding-segment-choice" data-selected={kind === option ? "true" : undefined}>
                  <input className="ui-choice sr-only" type="radio" name="forward-kind" value={option} checked={kind === option} onChange={() => setKind(option)} />
                  <span>{t(`forwarding.kind.${option}`)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="forwarding-field">
            <span className="forwarding-field-label">{kind === "remote" ? t("forwarding.remote_port") : t("forwarding.local_port")}</span>
            <input className="ui-control" inputMode="numeric" placeholder="0" value={localPort} onChange={(event) => { setLocalPort(event.target.value); setFieldErrors((current) => ({ ...current, localPort: false })); }} aria-invalid={fieldErrors.localPort ? "true" : undefined} aria-describedby="forwarding-port-hint" />
          </label>
          {fieldAlert("localPort", "forwarding.field.invalid_port")}
          <span id="forwarding-port-hint" className="forwarding-panel-span">{t(kind === "remote" ? "forwarding.remote_port_hint" : "forwarding.port_hint")}</span>
          {kind === "local" && (
            <>
              <label className="forwarding-field">
                <span className="forwarding-field-label">{t("forwarding.target_host")}</span>
                <input className="ui-control" placeholder="127.0.0.1" value={targetHost} onChange={(event) => { setTargetHost(event.target.value); setFieldErrors((current) => ({ ...current, targetHost: false })); }} aria-invalid={fieldErrors.targetHost ? "true" : undefined} />
              </label>
              {fieldAlert("targetHost", "forwarding.field.invalid_host")}
              <label className="forwarding-field">
                <span className="forwarding-field-label">{t("forwarding.target_port")}</span>
                <input className="ui-control" inputMode="numeric" placeholder="8080" value={targetPort} onChange={(event) => { setTargetPort(event.target.value); setFieldErrors((current) => ({ ...current, targetPort: false })); }} aria-invalid={fieldErrors.targetPort ? "true" : undefined} />
              </label>
              {fieldAlert("targetPort", "forwarding.field.invalid_port")}
            </>
          )}
          {kind === "remote" && (
            <>
              <label className="forwarding-field">
                <span className="forwarding-field-label">{t("forwarding.local_target_port")}</span>
                <input className="ui-control" inputMode="numeric" placeholder="3000" value={targetPort} onChange={(event) => { setTargetPort(event.target.value); setFieldErrors((current) => ({ ...current, targetPort: false })); }} aria-invalid={fieldErrors.targetPort ? "true" : undefined} />
              </label>
              {fieldAlert("targetPort", "forwarding.field.invalid_port")}
            </>
          )}
          <label className="ssh-connect-toggle">
            <input className="ui-choice" type="checkbox" checked={recreateOnReconnect} onChange={(event) => setRecreateOnReconnect(event.target.checked)} />
            <span>{t("forwarding.recreate")}</span>
          </label>
        </form>
      )}
      <p className="forwarding-panel-p">{t("forwarding.loopback_only")}</p>
      </div>
      {binding && (
        <button form={formId} type="submit" className="ui-button ui-button--primary forwarding-submit" disabled={loading}>{t("forwarding.start")}</button>
      )}
    </section>
  );
}
