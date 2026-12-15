import type { SshHostProfile, SshProfileEntryV1, SshProfilesPanelModelV1 } from "./hosts-model.ts";
import { resolveSshProfileRoute } from "./hosts-model.ts";
import { liveSessionsOnRoute } from "../session/sidebar-groups.ts";
import { readyBindingForSession } from "../terminal/lib/connection-state.ts";
import type { Session } from "../../ui/types.ts";

export function sshHostStatus(sessions: readonly Session[]) {
  if (sessions.some((session) => readyBindingForSession(session))) return "online";
  if (sessions.some((session) => session.connection?.phase === "needsUserAction")) return "needsUserAction";
  if (sessions.some((session) => session.connection && !["failed", "disconnected", "exited"].includes(session.connection.phase))) return "connecting";
  return "offline";
}

export function sshConnectPrefillFromProfile(
  profile: SshHostProfile,
  panel: SshProfilesPanelModelV1,
  source: "saved" | "sshConfig" = "saved",
) {
  const resolution = resolveSshProfileRoute(profile.id, source, panel);
  const target = resolution.status === "ready" ? resolution.route.target : profile;
  const jump = resolution.status === "ready" ? resolution.route.jump : undefined;
  return {
    host: target.host,
    ...(profile.label.trim() ? { hostLabel: profile.label.trim() } : {}),
    port: target.port,
    user: target.user,
    authMethod: target.authMethod,
    identityFile: target.identityFile || undefined,
    certificateFile: target.certificateFile,
    ...(profile.autoReconnect ? { autoReconnect: true } : {}),
    ...(profile.injectShellIntegration === false ? { injectShellIntegration: false } : {}),
    ...(profile.postConnectCommand ? { postConnectCommand: profile.postConnectCommand } : {}),
    ...(jump
      ? {
          route: {
            profileId: jump.id,
            jump: {
              host: jump.host,
              port: jump.port,
              user: jump.user,
              authMethod: jump.authMethod,
              identityFile: jump.identityFile || undefined,
              certificateFile: jump.certificateFile,
            },
          },
        }
      : {}),
  };
}

/** Prefill for a deduped row: the saved profile wins, the shadowed config entry fills a missing key. */
export function sshConnectPrefillFromEntry(entry: SshProfileEntryV1, panel: SshProfilesPanelModelV1) {
  const prefill = sshConnectPrefillFromProfile(entry.profile, panel, entry.source);
  const config = entry.configProfile;
  const usesKey = !prefill.authMethod || prefill.authMethod === "auto" || prefill.authMethod === "key";
  if (!config || prefill.identityFile || !usesKey || !config.identityFile) return prefill;
  return {
    ...prefill,
    identityFile: config.identityFile,
    certificateFile: prefill.certificateFile || config.certificateFile,
  };
}

export function hostProfileButtonLabel(profile: SshHostProfile): string {
  const label = profile.label.trim();
  if (label) return label;
  return profile.port === 22 ? `${profile.user}@${profile.host}` : `${profile.user}@${profile.host}:${profile.port}`;
}

/** `user@host:port`, always with the port so a non-default one is never hidden. */
export function hostEndpointLabel(profile: SshHostProfile): string {
  return `${profile.user ? `${profile.user}@` : ""}${profile.host}:${profile.port}`;
}

/**
 * Card/row title: a real name (custom label or ~/.ssh/config alias), else the
 * bare host. A label that only repeats `user@host` would duplicate the endpoint
 * line below it, so it falls back to the alias or host as well.
 */
export function hostEntryTitle(entry: SshProfileEntryV1): string {
  const { profile } = entry;
  const label = profile.label.trim();
  const generated = new Set([`${profile.user}@${profile.host}`, hostEndpointLabel(profile), profile.host]);
  if (label && !generated.has(label)) return entry.aliases?.length && entry.source === "sshConfig" ? entry.aliases.join(" · ") : label;
  return entry.configProfile?.label.trim() || profile.host;
}

/** Live sessions a host row may reuse: its own target reached through the jump route it connects with. */
export function liveSessionsForHost(
  sessions: readonly Session[],
  entry: SshProfileEntryV1,
  panel: SshProfilesPanelModelV1,
): Session[] {
  const resolution = resolveSshProfileRoute(entry.profile.id, entry.source, panel);
  if (resolution.status === "rejected") return [];
  return liveSessionsOnRoute(sessions, resolution.route.target, resolution.route.jump);
}
