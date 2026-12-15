import type { DirEntry } from "@/modules/fs/fs-bridge";

export type SortKey = "name" | "size" | "modified";
export type SortDirection = "asc" | "desc";

export function isUsableDirEntryName(name: string): boolean {
  return name.length > 0 && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\0");
}

export function usableExplorerEntries<T extends { name: string }>(entries: readonly T[]): T[] {
  return entries.filter((entry) => isUsableDirEntryName(entry.name));
}

export function joinPath(base: string, name: string): string {
  if (!isUsableDirEntryName(name)) return base || "/";
  if (!base || base === "/") return `/${name}`;
  return base.endsWith("/") ? base + name : `${base}/${name}`;
}

export function parentPath(path: string): string {
  if (path === "/") return "/";
  const trimmed = path.endsWith("/") && path.length > 1 ? path.slice(0, -1) : path;
  const idx = trimmed.lastIndexOf("/");
  if (idx <= 0) return trimmed.startsWith("~") ? "~" : "/";
  return trimmed.slice(0, idx);
}

export function compactRelativePath(path: string): string {
  const parts = path.split("/").filter(Boolean);
  if (parts.length <= 3) return path;
  return "…/" + parts.slice(-3).join("/");
}

function compareEntries(a: DirEntry, b: DirEntry, key: SortKey, direction: SortDirection): number {
  const factor = direction === "asc" ? 1 : -1;
  if (key === "modified" && a.mtime !== b.mtime) return (a.mtime - b.mtime) * factor;
  if (key === "size" && a.size !== b.size) return (a.size - b.size) * factor;
  const insensitive = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  const nameOrder = insensitive !== 0 ? insensitive : a.name.localeCompare(b.name);
  return key === "name" ? nameOrder * factor : nameOrder;
}

export function sortExplorerEntries(
  entries: readonly DirEntry[],
  key: SortKey,
  direction: SortDirection,
  pinnedFileName?: string,
): DirEntry[] {
  const rank = (entry: DirEntry) => entry.kind === "dir" ? 1 : entry.name === pinnedFileName ? 0 : 2;
  return [...entries].sort((a, b) => rank(a) - rank(b) || compareEntries(a, b, key, direction));
}

/** Compact size for the Size column: `512 B`, `4.2 KB`, `48 KB`, `1.3 MB`; directories show `--`. */
export function formatEntrySize(entry: Pick<DirEntry, "kind" | "size">): string {
  if (entry.kind === "dir") return "--";
  if (!Number.isFinite(entry.size) || entry.size < 0) return "--";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = entry.size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits).replace(/\.0$/, "")} ${units[unit]}`;
}

export function formatModifiedTime(mtime: number, now = new Date()): string {
  if (!Number.isFinite(mtime) || mtime <= 0) return "—";
  const date = new Date(mtime);
  if (Number.isNaN(date.getTime())) return "—";
  if (date.toDateString() === now.toDateString()) {
    return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
  }
  if (date.getFullYear() === now.getFullYear()) {
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
  }
  return new Intl.DateTimeFormat(undefined, { year: "numeric", month: "numeric", day: "numeric" }).format(date);
}

export function nextOperationId(): string {
  return globalThis.crypto?.randomUUID?.()
    ?? `remote-fs-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
