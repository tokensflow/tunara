import type { InspectorTab } from "@/state/ui";

export const INSPECTOR_TAB_IDS: readonly InspectorTab[] = [
  "files",
  "changes",
  "preview",
  "transfers",
  "forwarding",
];

const REMOTE_ONLY_INSPECTOR_TAB_IDS = new Set<InspectorTab>([
  "transfers",
  "forwarding",
]);

interface InspectorNavigationOptions {
  filesOnly: boolean;
  isRemote: boolean;
  previewAvailable?: boolean;
  hasInProgressTransfer?: boolean;
  current?: InspectorTab;
}

export interface InspectorNavigationModel {
  all: readonly InspectorTab[];
  primary: readonly InspectorTab[];
  secondary: readonly InspectorTab[];
}

export function resolveInspectorNavigation({
  filesOnly,
  isRemote,
  previewAvailable = false,
  hasInProgressTransfer = false,
  current,
}: InspectorNavigationOptions): InspectorNavigationModel {
  if (filesOnly) {
    return { all: ["files"], primary: ["files"], secondary: [] };
  }

  const all = INSPECTOR_TAB_IDS.filter((id) => !REMOTE_ONLY_INSPECTOR_TAB_IDS.has(id) || isRemote);
  const primary = all.filter((id) => id === "files"
    || id === current
    || (!isRemote && id === "changes")
    || (isRemote && (id === "forwarding" || id === "transfers"))
    || (id === "preview" && previewAvailable)
    || (id === "transfers" && hasInProgressTransfer));
  return { all, primary, secondary: all.filter((id) => !primary.includes(id)) };
}

/**
 * Tabs that fit on one row of `available` px, in their original order. When
 * the active tab would overflow it replaces the last fitting tab, so the
 * selection is always visible; everything else moves to the "…" menu.
 */
export function fitInspectorTabs<T>(
  tabs: readonly T[],
  widths: readonly number[],
  available: number,
  active: T,
  gap = 0,
): { visible: T[]; overflow: T[] } {
  let used = 0;
  let count = 0;
  for (const width of widths) {
    const next = used + (count ? gap : 0) + width;
    if (next > available) break;
    used = next;
    count += 1;
  }
  const visible = tabs.slice(0, Math.max(1, count));
  const activeIndex = tabs.indexOf(active);
  if (activeIndex >= visible.length && activeIndex >= 0) {
    let free = available - used;
    while (visible.length > 1 && free < widths[activeIndex]) {
      free += widths[tabs.indexOf(visible.pop()!)] + gap;
    }
    visible.push(active);
  }
  return { visible, overflow: tabs.filter((tab) => !visible.includes(tab)) };
}
