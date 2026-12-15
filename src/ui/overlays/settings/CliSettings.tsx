import { useState } from "react";
import { AgentBadge } from "@/ui/agents";
import { AGENT_REGISTRY } from "@/modules/agent/registry";
import { useT } from "@/modules/i18n";
import { RefreshIcon } from "../../shared";
import { Icon, PencilSimple } from "@/ui/icons";
import { SECTION_LABEL } from "./controls";
import type { useCliStatus, ResolveSource } from "./useCliStatus";

const SOURCE_LABEL_KEYS: Record<ResolveSource, string> = {
  userOverride: "settings.cli.source.user_override",
  loginShellPath: "settings.cli.source.login_shell_path",
  systemPath: "settings.cli.source.system_path",
  notFound: "settings.cli.source.not_found",
};

/** About: resolved agent CLI paths, login preflights, and path overrides. */
export function CliSettings({ resolvedClis, cliError, overrideError, preflights, loadCliStatus, applyOverride }: ReturnType<typeof useCliStatus>) {
  const t = useT();
  const [editingOverride, setEditingOverride] = useState<string | null>(null);
  const [overrideDraft, setOverrideDraft] = useState("");

  const resolvedByCode = new Map((resolvedClis ?? []).map((cli) => [cli.name, cli]));
  const installedCliCount = AGENT_REGISTRY.filter(({ code }) => !!resolvedByCode.get(code)?.path).length;

  const saveOverride = (code: string, cliBin: string, path: string) => {
    setEditingOverride(null);
    applyOverride(code, cliBin, path);
  };

  return (
    <div className="cli-settings-div">
      <div className="cli-settings-div-2">{t("settings.cli.changes_hint")}</div>
      {overrideError && <div role="alert" className="cli-settings-div-3">{t("settings.cli.override_error")}</div>}
      <div className="cli-settings-div-4">
        <div className="cli-settings-div-5">
          <div style={{ ...SECTION_LABEL, marginBottom: 4 }}>{t("settings.cli.path_label")}</div>
          <div className="cli-settings-div-6">
            {resolvedClis === null ? t("settings.cli.scanning") : t("settings.cli.found", { count: installedCliCount, total: AGENT_REGISTRY.length })}
          </div>
        </div>
        <button
          onClick={loadCliStatus}
          className="hover-bg"
          disabled={resolvedClis === null}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "5px 9px",
            borderRadius: "var(--r-btn)",
            border: "1px solid var(--c-border-2)",
            background: "var(--c-bg-white)",
            color: "var(--c-text-3)",
            fontSize: "var(--fs-secondary)",
            cursor: resolvedClis === null ? "default" : "pointer",
            opacity: resolvedClis === null ? 0.55 : 1,
            flexShrink: 0,
          }}
        >
          <RefreshIcon size={12} />
          {t("settings.cli.refresh")}
        </button>
      </div>
      {resolvedClis === null && (
        <div className="cli-settings-div-7">{t("settings.cli.detecting")}</div>
      )}
      {cliError && (
        <div className="cli-settings-div-8">
          {t("settings.cli.error")}
        </div>
      )}
      {resolvedClis !== null && (
        <div className="cli-settings-div-9">
          {AGENT_REGISTRY.map(({ code, name, cliBin }) => {
            const cli = resolvedByCode.get(code);
            const installed = !!cli?.path;
            const source = cli?.source ?? "notFound";
            const pf = preflights[code];
            const isEditing = editingOverride === code;
            return (
              <div key={code} className="cli-settings-div-10">
                <div className="cli-settings-div-11">
                  <AgentBadge agent={code} size={28} disabled={!installed} />
                  <div className="cli-settings-div-12">
                    <div className="cli-settings-div-13">
                      <span className="cli-settings-span">{name}</span>
                      {installed && pf && !pf.loggedIn && (
                        <span className="cli-settings-span-2">
                          {t("settings.cli.not_logged_in")}
                        </span>
                      )}
                    </div>
                    <div className="cli-settings-div-14" data-missing={installed ? undefined : "true"}>
                      {installed ? cli?.path : t("settings.cli.not_on_path")}
                    </div>
                  </div>
                  <span style={{ fontSize: "var(--fs-meta)", color: installed ? "var(--c-success)" : "var(--c-text-5)", fontWeight: 600, flexShrink: 0 }}>
                    {installed ? t(SOURCE_LABEL_KEYS[source]) : t("settings.cli.source.not_found")}
                  </span>
                  <button
                    onClick={() => {
                      setEditingOverride(isEditing ? null : code);
                      setOverrideDraft(cli?.path ?? "");
                    }}
                    className="hover-bg"
                    title={t("settings.cli.override")}
                    aria-label={t("settings.cli.override")}
                    style={{ width: 24, height: 24, borderRadius: "var(--r-btn)", border: "none", background: "transparent", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, color: isEditing ? "var(--c-accent)" : "var(--c-text-5)" }}
                  >
                    <Icon icon={PencilSimple} size={13} />
                  </button>
                </div>
                {isEditing && (
                  <div className="cli-settings-div-15">
                    <input
                      value={overrideDraft}
                      onChange={(e) => setOverrideDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === "Enter") { e.preventDefault(); saveOverride(code, cliBin, overrideDraft); }
                        else if (e.key === "Escape") { e.preventDefault(); setEditingOverride(null); }
                      }}
                      autoFocus
                      spellCheck={false}
                      data-modal-escape="local"
                      placeholder={t("settings.cli.override_placeholder")}
                      className="cli-settings-input"
                    />
                    <button
                      onClick={() => saveOverride(code, cliBin, overrideDraft)}
                      className="hover-bg cli-settings-button"
                      
                    >
                      {t("settings.cli.override_save")}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
