import type { ConnectionPhase } from "../terminal/lib/connection-state.ts";
import { deriveTitle, type RemoteInfo, type Session } from "../../ui/types.ts";
import { defaultSessionTitle } from "./default-title.ts";

export type SidebarGroupKind = "local" | "ssh";

export interface SidebarGroup {
  key: string;
  kind: SidebarGroupKind;
  sessions: Session[];
}

export interface SshEndpointRef {
  user: string;
  host: string;
  port: number;
}

/** Host identity for sidebar grouping. Jump route and key path are connection details, not group identity. */
export function sshEndpointLabel(remote: SshEndpointRef): string {
  return remote.port === 22
    ? `${remote.user}@${remote.host}`
    : `${remote.user}@${remote.host}:${remote.port}`;
}

export function sidebarGroupKeyFromEndpoint(remote: SshEndpointRef): string {
  return `ssh:${remote.user}@${remote.host.trim().toLowerCase()}:${remote.port}`;
}

export function sidebarGroupKey(session: Pick<Session, "dir" | "remote">): string {
  if (session.remote) return sidebarGroupKeyFromEndpoint(session.remote);
  return `local:${session.dir}`;
}

/** OSC 7 rewrites SSH `dir` to an absolute POSIX path; anything else is still the user@host label. */
export function knownRemoteCwd(dir: string): string | null {
  const trimmed = dir.trim();
  return trimmed.startsWith("/") ? trimmed : null;
}

export function sidebarCwdLabel(session: Pick<Session, "dir" | "remote">): string {
  if (!session.remote) {
    const parts = session.dir.split("/");
    return parts[parts.length - 1] || session.dir;
  }
  const cwd = knownRemoteCwd(session.dir);
  if (!cwd) return session.dir;
  const parts = cwd.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || cwd;
}

/** Program name of the running foreground command, e.g. `vim` for `sudo vim /etc/hosts`. */
export function sidebarActivityLabel(session: Pick<Session, "agent" | "runState" | "lastCommand">): string {
  if (session.agent || session.runState !== "running") return "";
  // In `cd repo && lazygit` the program left running is the last one in the chain.
  const last = session.lastCommand?.split(/&&|\|\||;/).map((part) => part.trim()).filter(Boolean).pop();
  const tokens = last?.split(/\s+/) ?? [];
  const program = tokens.find((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token) && token !== "sudo" && token !== "exec" && token !== "command");
  return program?.split("/").pop() ?? "";
}

// ssh(1) options that consume the next word, so it is not mistaken for the host.
const SSH_OPTIONS_WITH_VALUE = new Set("BbcDEeFIiJLlmOoPpQRSWw".split(""));

/**
 * Destination of an `ssh` typed into a local shell and still in the
 * foreground (`ssh us-16gb`, `ssh -p 2222 me@box`), so the status bar can stop
 * claiming the pane is local. Tunara-managed SSH sessions carry `remote`
 * instead and never reach this.
 */
export function foregroundSshTarget(session: Pick<Session, "agent" | "runState" | "lastCommand" | "remote">): string | null {
  if (session.remote || sidebarActivityLabel(session) !== "ssh") return null;
  const last = session.lastCommand?.split(/&&|\|\||;/).map((part) => part.trim()).filter(Boolean).pop() ?? "";
  const words = last.split(/\s+/);
  for (let i = words.findIndex((word) => word.split("/").pop() === "ssh") + 1; i < words.length; i += 1) {
    const word = words[i];
    if (word === "--") return words[i + 1] ?? null;
    if (!word.startsWith("-")) return word;
    const flag = word.slice(1);
    if (flag.length === 1 && SSH_OPTIONS_WITH_VALUE.has(flag)) i += 1;
  }
  return null;
}

export function groupSessionsForSidebar(sessions: readonly Session[]): SidebarGroup[] {
  const groups = new Map<string, SidebarGroup>();
  for (const session of sessions) {
    const key = sidebarGroupKey(session);
    const existing = groups.get(key);
    if (existing) {
      existing.sessions.push(session);
      continue;
    }
    groups.set(key, {
      key,
      kind: session.remote ? "ssh" : "local",
      sessions: [session],
    });
  }
  return [...groups.values()];
}

export function sessionMatchesSidebarSearch(session: Session, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const { primary, subtitle } = deriveTitle(session);
  if (primary.toLowerCase().includes(q) || subtitle.toLowerCase().includes(q)) return true;
  if (session.dir.toLowerCase().includes(q)) return true;
  const remote = session.remote;
  if (!remote) return false;
  const haystack = [
    remote.user,
    remote.host,
    String(remote.port),
    sshEndpointLabel(remote),
    sidebarGroupKeyFromEndpoint(remote),
  ].join(" ").toLowerCase();
  return haystack.includes(q);
}

export function representativeSession(
  sessions: readonly Session[],
  activeSessionId: string,
): Session | undefined {
  const active = sessions.find((session) => session.id === activeSessionId);
  if (active) return active;
  return sessions.reduce<Session | undefined>(
    (latest, session) => !latest || session.updatedAt >= latest.updatedAt ? session : latest,
    undefined,
  );
}

export function liveSessionsOnEndpoint(
  sessions: readonly Session[],
  endpoint: SshEndpointRef,
): Session[] {
  const key = sidebarGroupKeyFromEndpoint(endpoint);
  return sessions.filter((session) => sidebarGroupKey(session) === key);
}

/** Live sessions on this endpoint opened through this jump host, or directly when `jump` is missing. */
export function liveSessionsOnRoute(
  sessions: readonly Session[],
  endpoint: SshEndpointRef,
  jump: SshEndpointRef | undefined,
): Session[] {
  const jumpKey = jump ? sidebarGroupKeyFromEndpoint(jump) : null;
  return liveSessionsOnEndpoint(sessions, endpoint).filter((session) => {
    const sessionJump = session.remote?.route?.jump;
    return (sessionJump ? sidebarGroupKeyFromEndpoint(sessionJump) : null) === jumpKey;
  });
}

export function sshCardConnectionPhase(
  session: Pick<Session, "remote" | "connection">,
): ConnectionPhase | null {
  if (!session.remote) return null;
  const phase = session.connection?.phase;
  if (!phase || phase === "ready") return null;
  return phase;
}

export type ConnectionPhaseTone = "success" | "neutral" | "error" | "warning" | "progress";

/** Foreground and tinted background for a connection tone; shared by the sidebar badge and titlebar dot. */
export const CONNECTION_TONE_COLORS: Record<ConnectionPhaseTone, { color: string; background: string }> = {
  success: { color: "var(--c-success)", background: "color-mix(in srgb, var(--c-success) 14%, transparent)" },
  neutral: { color: "var(--c-text-5)", background: "var(--c-bg-3)" },
  error: { color: "var(--c-error)", background: "var(--c-error-bg)" },
  warning: { color: "var(--c-warning-text)", background: "var(--c-warning-bg)" },
  progress: { color: "var(--c-accent-text)", background: "color-mix(in srgb, var(--c-accent) 14%, transparent)" },
};

export function sshConnectionPhaseTone(
  phase: ConnectionPhase,
): ConnectionPhaseTone {
  if (phase === "ready") return "success";
  if (phase === "pending") return "neutral";
  if (phase === "failed" || phase === "disconnected" || phase === "exited") return "error";
  if (phase === "needsUserAction" || phase === "verifyingHostKey") return "warning";
  return "progress";
}

/** True while an SSH session is still connecting (no PTY yet, but not failed or closed). */
export function sshConnectInProgress(session: Pick<Session, "remote" | "connection">): boolean {
  const phase = sshCardConnectionPhase(session);
  return phase !== null && sshConnectionPhaseTone(phase) !== "error";
}

export function localDirFromGroup(group: Pick<SidebarGroup, "kind" | "sessions">): string | null {
  if (group.kind !== "local" || group.sessions.length === 0) return null;
  return group.sessions[0]?.dir ?? null;
}

/**
 * The terminal title for the titlebar pill without the place the pill already
 * shows: `root · HerdR 2` beside `/root` becomes `HerdR 2`, a bare `root` (an
 * idle shell in that folder) disappears, and `root 2`, numbered because other
 * terminals share the folder, keeps its number as `Terminal 2`.
 */
export function titlebarTerminalActivity(title: string, cwd: string | null): string {
  if (!cwd) return title;
  const place = cwd === "/" ? "/" : cwd.replace(/\/+$/, "").split("/").pop() || cwd;
  if (title === place) return "";
  if (title.startsWith(`${place} `) && /^[1-9]\d*$/.test(title.slice(place.length + 1))) {
    return defaultSessionTitle(Number(title.slice(place.length + 1)));
  }
  return title.startsWith(`${place} · `) ? title.slice(place.length + 3) : title;
}

/**
 * Titlebar pill text. SSH shows the host alias, else `host:port` without
 * `user@`: the user already shows up in the path (`/root`) and the full
 * endpoint stays in `detail` for the tooltip.
 */
export function titlebarDeviceCaption(group: SidebarGroup): { label: string; detail: string } {
  if (group.kind === "ssh") {
    const remote = sshRemoteFromGroup(group);
    const endpoint = remote ? sshEndpointLabel(remote) : group.key;
    const displayName = remote?.hostLabel?.trim()
      || (remote ? (remote.port === 22 ? remote.host : `${remote.host}:${remote.port}`) : endpoint);
    const cwd = group.sessions.map((session) => knownRemoteCwd(session.dir)).find(Boolean) ?? null;
    return {
      label: cwd ? `${displayName} · ${cwd}` : displayName,
      detail: cwd ? `${endpoint} · ${cwd}` : endpoint,
    };
  }
  const dir = localDirFromGroup(group) ?? group.key.replace(/^local:/, "");
  const repo = group.sessions.find((session) => session.workspace)?.workspace?.repository.name;
  const parts = dir.split("/").filter(Boolean);
  const basename = parts[parts.length - 1] || dir;
  return { label: repo || basename, detail: dir };
}

export function sshRemoteFromGroup(group: Pick<SidebarGroup, "kind" | "sessions">): RemoteInfo | null {
  if (group.kind !== "ssh") return null;
  return group.sessions.find((session) => session.remote)?.remote ?? null;
}
