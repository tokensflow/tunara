import { useEffect, useMemo, useState } from "react";
import { useT } from "@/modules/i18n";
import { loadSshProfilesPanel, sshProfileEntries, type SshProfileEntryV1, type SshProfilesPanelModelV1 } from "@/modules/ssh/hosts-bridge";
import { hostEndpointLabel, hostEntryTitle, hostProfileButtonLabel, liveSessionsForHost, sshConnectPrefillFromEntry, sshHostStatus } from "@/modules/ssh/hosts-prefill";
import { connectSshEntryDirect } from "@/modules/ssh/manual-reconnect";
import { representativeSession } from "@/modules/session/sidebar-groups";
import { connectionNeedsYou } from "@/modules/session/session-attention";
import { autoTitleCollides, sessionDisplayTitle } from "@/modules/session/default-title";
import { readyBindingForSession } from "@/modules/terminal/lib/connection-state";
import { useSessionsStore } from "@/state/sessions";
import { useUIStore } from "@/state/ui";
import { SearchIcon } from "./shared";
import { ArrowLeft, FolderSimple, HardDrives, Icon, Plus, Terminal } from "@/ui/icons";
import type { Session } from "./types";
import "@/styles/ssh-hosts.css";

type HostFilter = "all" | "online" | "offline";

type DashboardHost = SshProfileEntryV1;

const EMPTY_PANEL: SshProfilesPanelModelV1 = {
  schemaVersion: 1,
  savedProfiles: [],
  configProfiles: [],
  configSkipped: 0,
  configDiagnostics: [],
};

function ServerIcon() {
  return <Icon icon={HardDrives} size={18} />;
}

export function SshHostsDashboard({ sessions }: { sessions: Session[] }) {
  const t = useT();
  const hostSummary = (live: Session[]) => {
    const status = sshHostStatus(live);
    const pending = live.length > 1 ? live.filter(connectionNeedsYou).length : 0;
    const label = pending
      ? t("ssh.dashboard.status.mixed", { online: live.filter(readyBindingForSession).length, pending })
      : status === "needsUserAction" ? t("connection.phase.needsUserAction") : t(`ssh.dashboard.status.${status}`);
    return { status, label, pending: pending || undefined };
  };
  const sshProfilesEpoch = useUIStore((state) => state.sshProfilesEpoch);
  const [panel, setPanel] = useState(EMPTY_PANEL);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<HostFilter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [loadNonce, setLoadNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    void loadSshProfilesPanel()
      .then((next) => {
        if (!cancelled) setPanel(next);
      })
      .catch(() => {
        if (!cancelled) {
          setPanel(EMPTY_PANEL);
          setLoadFailed(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [loadNonce, sshProfilesEpoch]);

  const hosts = useMemo<DashboardHost[]>(() => sshProfileEntries(panel), [panel]);

  useEffect(() => {
    if (hosts.length === 0) {
      setSelectedKey(null);
      return;
    }
    if (selectedKey && !hosts.some((host) => host.key === selectedKey)) setSelectedKey(null);
  }, [hosts, selectedKey]);

  const visibleHosts = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return hosts.filter((entry) => {
      if (filter !== "all") {
        const online = sshHostStatus(liveSessionsForHost(sessions, entry, panel)) === "online";
        if ((filter === "online") !== online) return false;
      }
      if (!normalized) return true;
      const profile = entry.profile;
      const alias = [entry.configProfile?.label ?? "", ...(entry.aliases ?? [])].join(" ");
      return `${profile.label} ${alias} ${profile.user} ${profile.host} ${profile.port}`.toLowerCase().includes(normalized);
    });
  }, [filter, hosts, panel, query, sessions]);

  const selected = hosts.find((host) => host.key === selectedKey) ?? null;
  const selectedLive = selected ? liveSessionsForHost(sessions, selected, panel) : [];
  const selectedConnection = hostSummary(selectedLive);

  const sourceLabel = (entry: DashboardHost) => entry.source === "saved"
    ? entry.configProfile ? `${t("ssh.source.saved")} · ~/.ssh/config` : t("ssh.source.saved")
    : "~/.ssh/config";

  const openConnection = (entry: DashboardHost) => {
    const live = liveSessionsForHost(useSessionsStore.getState().sessions, entry, panel);
    const activeId = useSessionsStore.getState().activeSessionId ?? "";
    const current = representativeSession(live.filter((session) => readyBindingForSession(session)), activeId)
      ?? representativeSession(live, activeId);
    if (current) {
      useSessionsStore.getState().setActive(current.id);
      useUIStore.getState().showTerminal();
      return;
    }
    connectSshEntryDirect(entry, panel);
  };

  const openFiles = (entry: DashboardHost) => {
    openConnection(entry);
    const ui = useUIStore.getState();
    ui.setInspectorTab("files");
    ui.setPanelVisible(true);
  };

  return (
    <div className="ssh-dashboard-container">
    <main className="ssh-dashboard" data-detail-open={selected ? "true" : "false"} aria-labelledby="ssh-dashboard-title">
      <section className="ssh-dashboard-list">
        <header className="ssh-dashboard-header">
          <div>
            <span className="ssh-dashboard-kicker">SSH</span>
            <h1 id="ssh-dashboard-title">{t("ssh.dashboard.title")}</h1>
            <p>{t("ssh.dashboard.subtitle")}</p>
          </div>
          <div className="ssh-dashboard-header-actions">
            {sessions.length > 0 && (
              <button type="button" className="ui-button ssh-dashboard-back" onClick={() => useUIStore.getState().showTerminal()}>
                <Icon icon={ArrowLeft} size={14} weight="bold" />{t("ssh.dashboard.back_terminal")}
              </button>
            )}
            <button type="button" className="ui-button ui-button--primary ssh-dashboard-add" onClick={() => useUIStore.getState().openSshConnect()}>
              <Icon icon={Plus} size={15} />{t("ssh.dashboard.add")}
            </button>
          </div>
        </header>

        <div className="ssh-dashboard-toolbar">
          <label className="ssh-dashboard-search">
            <SearchIcon />
            <span className="sr-only">{t("ssh.dashboard.search")}</span>
            <input className="ui-control" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("ssh.dashboard.search")} />
          </label>
          <div className="ssh-dashboard-filters" role="group" aria-label={t("ssh.dashboard.filter.label")}>
            {(["all", "online", "offline"] as const).map((value) => (
              <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                {t(`ssh.dashboard.filter.${value}`)}
              </button>
            ))}
          </div>
          <span className="ssh-dashboard-count">{t("ssh.dashboard.count", { count: visibleHosts.length })}</span>
        </div>

        <div className="ssh-dashboard-scroll">
          {!loading && !loadFailed && panel.configSkipped > 0 && (
            <details className="ssh-dashboard-config-notice">
              <summary>{t("ssh.config.summary", { available: panel.configProfiles.length, skipped: panel.configSkipped })}</summary>
              {panel.configDiagnostics.length > 0 && (
                <ul className="ssh-dashboard-config-diagnostics">
                  {panel.configDiagnostics.slice(0, 8).map((diag, idx) => (
                    <li key={`${diag.alias}-${diag.line}-${idx}`}>
                      <code>{diag.alias}</code>
                      <span>{diag.directive || diag.code}</span>
                    </li>
                  ))}
                </ul>
              )}
            </details>
          )}
          {loading && <div className="ssh-dashboard-state" role="status">{t("ssh.dashboard.loading")}</div>}
          {!loading && loadFailed && (
            <div className="ssh-dashboard-state" role="alert">
              <strong>{t("ssh.dashboard.load_failed")}</strong>
              <button type="button" className="ui-button" onClick={() => setLoadNonce((value) => value + 1)}>{t("common.retry")}</button>
            </div>
          )}
          {!loading && !loadFailed && hosts.length === 0 && (
            <div className="ssh-dashboard-empty">
              <span className="ssh-dashboard-empty-icon"><ServerIcon /></span>
              <strong>{t("ssh.dashboard.empty.title")}</strong>
              <span>{t("ssh.dashboard.empty.detail")}</span>
              <button type="button" className="ui-button ui-button--primary" onClick={() => useUIStore.getState().openSshConnect()}>{t("ssh.dashboard.add")}</button>
            </div>
          )}
          {!loading && !loadFailed && hosts.length > 0 && visibleHosts.length === 0 && (
            <div className="ssh-dashboard-state" role="status">{t("ssh.dashboard.no_match")}</div>
          )}
          <div className="ssh-host-grid">
            {visibleHosts.map((entry) => {
              const live = liveSessionsForHost(sessions, entry, panel);
              const connection = hostSummary(live);
              return (
                <article
                  key={entry.key}
                  className="ssh-host-card"
                  data-selected={selectedKey === entry.key}
                  data-status={connection.status}
                >
                  <button
                    type="button"
                    className="ssh-host-card-hit"
                    aria-description={connection.label}
                    aria-pressed={selectedKey === entry.key}
                    aria-label={t("ssh.dashboard.open_details", { name: hostEntryTitle(entry) })}
                    onClick={() => setSelectedKey(entry.key)}
                  />
                  <span className="ssh-host-card-topline">
                    <span className="ssh-host-card-icon"><ServerIcon /></span>
                    <span className="ssh-host-card-identity">
                      <strong>{hostEntryTitle(entry)}</strong>
                      <span className="ssh-host-card-endpoint">
                        <span>{hostEndpointLabel(entry.profile)}</span>
                        <em className="ssh-host-source-badge" title={`${t("ssh.dashboard.source")}: ${sourceLabel(entry)}`}>{sourceLabel(entry)}</em>
                      </span>
                    </span>
                    <span className="ssh-host-status" data-pending={connection.pending}><i />{connection.label}</span>
                  </span>
                  {entry.profile.proxyJumpProfileId && (
                    <span className="ssh-host-card-meta">
                      <span><small>{t("ssh.dashboard.via_jump")}</small><b>{panel.configProfiles.concat(panel.savedProfiles).find((p) => p.id === entry.profile.proxyJumpProfileId)?.label ?? "—"}</b></span>
                    </span>
                  )}
                  <span className="ssh-host-card-actions">
                    <button type="button" className="ui-button ui-button--primary" onClick={() => openConnection(entry)}>
                      <Icon icon={Terminal} size={14} />
                      {live.length ? t("ssh.dashboard.open_terminal") : t("ssh.dashboard.card.terminal")}
                    </button>
                    <button type="button" className="ui-button" onClick={() => openFiles(entry)}>
                      <Icon icon={FolderSimple} size={14} />
                      {t("ssh.dashboard.card.files")}
                    </button>
                  </span>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {selected && (
        <aside className="ssh-host-detail" aria-label={t("ssh.dashboard.details")}>
          <header className="ssh-host-detail-header">
            <button type="button" className="ssh-host-detail-back" onClick={() => setSelectedKey(null)} aria-label={t("common.back")}><Icon icon={ArrowLeft} size={13} weight="bold" /></button>
            <span className="ssh-host-detail-icon"><ServerIcon /></span>
            <span>
              <strong>{hostEntryTitle(selected)}</strong>
              <small>{hostEndpointLabel(selected.profile)}</small>
            </span>
            <span className="ssh-host-status" data-status={selectedConnection.status} data-pending={selectedConnection.pending}><i />{selectedConnection.label}</span>
          </header>

          <div className="ssh-host-detail-scroll">
            <div className="ssh-host-detail-actions">
              <button type="button" className="ui-button ui-button--primary" onClick={() => openConnection(selected)}>
                <Icon icon={Terminal} size={15} />
                {selectedLive.length ? t("ssh.dashboard.open_terminal") : t("ssh.connect")}
              </button>
              {selectedLive.length > 0 && (
                <button type="button" className="ui-button" onClick={() => connectSshEntryDirect(selected, panel)}>
                  <Icon icon={Plus} size={13} />
                  {t("palette.cmd.new_ssh_session")}
                </button>
              )}
              <button type="button" className="ui-button" onClick={() => useUIStore.getState().openSshConnect(sshConnectPrefillFromEntry(selected, panel))}>
                {t("ssh.dashboard.edit")}
              </button>
            </div>

            <section className="ssh-host-detail-section">
              <h2>{t("ssh.dashboard.connection_info")}</h2>
              <dl className="ssh-host-facts">
                <div><dt>{t("ssh.auth.method")}</dt><dd>{t(`ssh.auth.${selected.profile.authMethod ?? "auto"}.label`)}</dd></div>
                {selected.profile.identityFile && (
                  <div><dt>{t("ssh.identityFile")}</dt><dd className="ssh-host-fact-mono">{selected.profile.identityFile}</dd></div>
                )}
                <div><dt>{t("ssh.dashboard.source")}</dt><dd>{sourceLabel(selected)}</dd></div>
                <div><dt>{t("ssh.dashboard.sessions")}</dt><dd>{selectedLive.length}</dd></div>
              </dl>
            </section>
            {selectedLive.length > 0 && (
              <section className="ssh-host-detail-section">
                <h2>{t("ssh.dashboard.active_sessions")}</h2>
                <div className="ssh-host-session-list">
                  {selectedLive.map((liveSession) => (
                    <button
                      key={liveSession.id}
                      type="button"
                      className="ui-button ssh-host-session-item"
                      data-pending={connectionNeedsYou(liveSession) || undefined}
                      onClick={() => {
                        useSessionsStore.getState().setActive(liveSession.id);
                        useUIStore.getState().showTerminal();
                      }}
                    >
                      <Icon icon={Terminal} size={13} />
                      <span>{sessionDisplayTitle(liveSession, { numbered: autoTitleCollides(liveSession, sessions) }) || liveSession.dir || hostProfileButtonLabel(selected.profile)}</span>
                      {liveSession.connection && <small>{t(`connection.phase.${liveSession.connection.phase}`)}</small>}
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        </aside>
      )}
    </main>
    </div>
  );
}
