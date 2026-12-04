export interface RecentTerminalDir {
  dir: string;
  label: string;
}

export interface RecentTerminalCommand {
  command: string;
  label: string;
}

export function collectRecentTerminalDirs(
  recentDirs: string[],
  activeDir: string | undefined,
  limit = 5,
): RecentTerminalDir[] {
  const seen = new Set<string>(activeDir ? [recentDirKey(activeDir)] : []);
  return recentDirs
    .flatMap((value) => {
      const dir = value;
      const key = recentDirKey(dir);
      if (!dir.trim() || seen.has(key)) return [];
      seen.add(key);
      return [{ dir, label: formatRecentDirLabel(dir) }];
    })
    .slice(0, limit);
}

/** `~/x` and `/Users/me/x` (or `/home/me/x`) are one folder; a trailing slash is not a new one. */
export function recentDirKey(dir: string): string {
  return dir.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, "~").replace(/(.)\/+$/, "$1");
}

export function collectRecentTerminalCommands(
  recentCommands: string[],
  activeCommand: string | undefined,
  limit = 5,
): RecentTerminalCommand[] {
  const active = activeCommand?.trim();
  const seen = new Set<string>();
  return recentCommands
    .flatMap((value) => {
      const command = value.trim();
      if (!command || /[\r\n]/.test(command) || command === active || seen.has(command)) return [];
      seen.add(command);
      return [{ command, label: command.length > 60 ? command.slice(0, 60) + "..." : command }];
    })
    .slice(0, limit);
}

function formatRecentDirLabel(dir: string): string {
  if (dir === "~") return "~";
  const trimmed = dir.replace(/\/+$/, "");
  return trimmed.split("/").filter(Boolean).pop() || dir;
}
