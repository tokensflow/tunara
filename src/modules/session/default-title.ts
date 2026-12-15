import { t, translationsOf } from "../i18n/core.ts";
import { agentNameForCode } from "../agent/registry.ts";
import { detectTerminalMultiplexer, herdrSessionName, terminalMultiplexerLabel, zellijSessionName } from "./terminal-multiplexer.ts";

export interface AutoTitledSession {
  title: string;
  customTitle?: string;
  defaultTitleIndex?: number;
  dir: string;
  remote?: unknown;
  agent?: string;
  runState: string;
  lastCommand?: string;
  shellTitle?: string;
}

export function isDefaultTitleIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value < 1_000_000;
}

/** Localized "Terminal N" label. Rendered at display time so it follows the UI language. */
export function defaultSessionTitle(index?: number): string {
  const base = t("session.default_title");
  return isDefaultTitleIndex(index) ? `${base} ${index}` : base;
}

/**
 * Recognizes a default title that older builds stored as a localized string
 * ("终端 2" / "Terminal 2", or the bare prefix) in any shipped locale.
 * Returns the number, 0 for the bare prefix, or null for a real title.
 */
export function parseDefaultSessionTitle(title: string | undefined): number | null {
  const trimmed = title?.trim();
  if (!trimmed) return null;
  for (const base of translationsOf("session.default_title")) {
    if (trimmed === base) return 0;
    if (!trimmed.startsWith(`${base} `)) continue;
    const suffix = trimmed.slice(base.length + 1);
    if (/^[1-9]\d{0,5}$/.test(suffix)) return Number(suffix);
  }
  return null;
}

/** What the automatic title can see besides the session itself. */
export interface AutoTitleContext {
  /** Basename of `$SHELL` on this Mac, shown for idle local terminals. */
  loginShell?: string;
  /** Cwd of the focused pane inside a polled multiplexer such as HerdR. */
  focusedCwd?: string | null;
  /** Another terminal has the same automatic title; append this one's number. */
  numbered?: boolean;
}

function lastPathSegment(path: string): string {
  if (path === "~" || path === "/") return path;
  const parts = path.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

/** Program left in the foreground of `cd repo && FOO=1 sudo vim x`, i.e. `vim`. */
function foregroundProgram(command: string | undefined): string {
  const last = command?.split(/&&|\|\||;/).map((part) => part.trim()).filter(Boolean).pop();
  const program = last?.split(/\s+/).find((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token) && !["sudo", "exec", "command", "env"].includes(token));
  return program?.split("/").pop() ?? "";
}

/**
 * "place · activity" for a terminal the user has not renamed, such as
 * `code · zsh`, `api · vim` or `commander · HerdR`. The place is the
 * multiplexer's focused directory or session name, else the terminal's cwd;
 * the activity is the multiplexer, agent or foreground program, else the
 * login shell. Empty while the cwd is still unknown (SSH before OSC 7).
 */
export function autoSessionTitle(session: AutoTitledSession, context: AutoTitleContext = {}): string {
  // Only a generic default name is replaced; a stored real title (an older
  // rename, or a host alias given at connect time) stays as the user set it.
  if (session.customTitle) return "";
  if (!isDefaultTitleIndex(session.defaultTitleIndex) && session.title.trim() && parseDefaultSessionTitle(session.title) === null) return "";
  const running = session.runState === "running";
  const multiplexer = !session.agent && running ? detectTerminalMultiplexer(session.lastCommand) : null;
  const dir = session.dir.trim();
  const cwd = session.remote ? (dir.startsWith("/") ? dir : "") : dir;
  const multiplexerName = multiplexer === "herdr" ? herdrSessionName(session.lastCommand)
    : multiplexer === "zellij" ? zellijSessionName(session) : null;
  const place = multiplexer && context.focusedCwd ? lastPathSegment(context.focusedCwd)
    : multiplexerName ?? (cwd ? lastPathSegment(cwd) : "");
  if (!place) return "";
  const activity = multiplexer ? terminalMultiplexerLabel(multiplexer)
    : session.agent ? agentNameForCode(session.agent) ?? session.agent
      : running ? foregroundProgram(session.lastCommand)
        : session.remote ? "" : context.loginShell ?? "";
  const title = activity && activity !== place ? `${place} · ${activity}` : place;
  return context.numbered && isDefaultTitleIndex(session.defaultTitleIndex) ? `${title} ${session.defaultTitleIndex}` : title;
}

/**
 * Whether another open terminal gets the same automatic title, as two idle
 * shells in one folder do; both then show their numbers (`code · zsh 2`).
 */
export function autoTitleCollides<T extends AutoTitledSession & { id: string }>(session: T, peers: readonly T[], context: AutoTitleContext = {}): boolean {
  const shared = { loginShell: context.loginShell };
  const title = autoSessionTitle(session, shared);
  return title !== "" && peers.some((peer) => peer.id !== session.id && autoSessionTitle(peer, shared) === title);
}

/** Custom title first, then the automatic title, then the numbered default, then the stored title. */
export function sessionDisplayTitle(session: AutoTitledSession, context?: AutoTitleContext): string {
  if (session.customTitle) return session.customTitle;
  const auto = autoSessionTitle(session, context);
  if (auto) return auto;
  if (isDefaultTitleIndex(session.defaultTitleIndex)) return defaultSessionTitle(session.defaultTitleIndex);
  return session.title;
}
