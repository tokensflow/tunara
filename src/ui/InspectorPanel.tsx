import {
  Activity,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useCallback,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { animate } from "motion/mini";
import { type Session } from "./types";
import { FileExplorer } from "./FileExplorer";
import { PreviewPanel } from "./PreviewPanel";
import { useUIStore } from "@/state/ui";
import { useSessionsStore } from "@/state/sessions";
import type { InspectorTab } from "@/state/ui";
import { useT } from "@/modules/i18n";
import {
  CloseIcon,
  PanelIconButton,
  PanelLoadingState,
} from "./shared";
import { DotsThree, GitBranch, Icon } from "@/ui/icons";
import { ContextMenu, type MenuEntry } from "./ContextMenu";
import { InspectorMenuSlot, type InspectorMenuItems } from "./inspector-menu-slot";
import { WorkspaceSourceChip } from "./WorkspaceSource";
import { currentWorkspaceWorktree } from "@/modules/git/workspace-context";
import { focusTabById, resolveRovingTabId, tabIdFromEventTarget } from "./lib/tab-list-navigation";
import type { SessionBindingV1 } from "@/modules/terminal/lib/pty-bridge";
import { INSPECTOR_TAB_DESCRIPTORS, resolveInspectorScope } from "./inspector-scope";
import { fitInspectorTabs, resolveInspectorNavigation } from "./inspector-navigation";
import { hasActivePreviewSource } from "@/modules/preview/preview-source";
import { useTransferStore } from "@/modules/ssh/transfer-store";
import { statusMultiplexer } from "@/modules/session/multiplexer-status";
import { useMultiplexerSummary } from "@/state/multiplexer-status";
import { sessionTerminalMultiplexer } from "@/modules/session/terminal-multiplexer";

const DiffPanel = lazy(() => import("./DiffPanel").then((module) => ({ default: module.DiffPanel })));
const TransferCenter = lazy(() => import("./TransferCenter").then((module) => ({ default: module.TransferCenter })));
const ForwardingPanel = lazy(() => import("@/modules/ssh/ForwardingPanel").then((module) => ({ default: module.ForwardingPanel })));

const INSPECTOR_TABPANEL_ID = "inspector-tabpanel";

interface InspectorPanelProps {
  session: Session;
  onClose?: () => void;
  filesOnly?: boolean;
}

function SwitcherButton({
  active,
  onClick,
  label,
  tabId,
  overflow = false,
  children,
}: {
  overflow?: boolean;
  active: boolean;
  onClick: () => void;
  label: string;
  tabId: InspectorTab;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      role="tab"
      aria-selected={active}
      aria-controls={INSPECTOR_TABPANEL_ID}
      aria-label={label}
      title={label}
      data-tab-id={tabId}
      tabIndex={active ? 0 : -1}
      data-active={active ? "true" : "false"}
      data-overflow={overflow || undefined}
      inert={overflow || undefined}
      className="inspector-tab"
    >
      {label}
      {children}
    </button>
  );
}

type IndicatorBox = { transform: string; width: string };

/** Converts a computed CSS time (`150ms`, `.15s`, `0s`) to seconds for Motion; anything unparsable is 0. */
export function cssDurationSeconds(value: string): number {
  const time = value.trim();
  const amount = Number.parseFloat(time);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return time.endsWith("ms") ? amount / 1000 : amount;
}

/** Keeps the shared tab underline under the selected tab and slides it with Motion when the tab changes. */
function useTabIndicator(listRef: RefObject<HTMLElement | null>, indicatorRef: RefObject<HTMLElement | null>, tab: InspectorTab) {
  const placed = useRef<IndicatorBox | null>(null);
  useLayoutEffect(() => {
    const indicator = indicatorRef.current;
    const list = listRef.current;
    if (!indicator || !list) return;
    const measure = (): IndicatorBox | null => {
      const target = list.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(tab)}"]`);
      if (!target) return null;
      const box = {
        transform: `translateX(${target.offsetLeft + 10}px)`,
        width: `${Math.max(0, target.offsetWidth - 20)}px`,
      };
      Object.assign(indicator.style, box);
      return box;
    };
    const from = placed.current;
    const to = measure();
    if (!to) return;
    placed.current = to;
    // --dur-workspace is 0ms under reduced motion, so the underline jumps instead of sliding.
    const duration = cssDurationSeconds(getComputedStyle(indicator).getPropertyValue("--dur-workspace"));
    const slide = from && duration
      ? animate(indicator, { transform: [from.transform, to.transform], width: [from.width, to.width] }, { duration, ease: [0.2, 0, 0, 1] })
      : null;
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => { placed.current = measure() ?? placed.current; }) : null;
    observer?.observe(list);
    for (const child of list.children) {
      if (child !== indicator) observer?.observe(child);
    }
    return () => {
      slide?.cancel();
      observer?.disconnect();
    };
  }, [listRef, indicatorRef, tab]);
}

function useInspectorPaneCwd(session: Session) {
  return useMultiplexerSummary(
    !session.remote && statusMultiplexer(sessionTerminalMultiplexer(session)) ? session.id : null,
  )?.focusedCwd ?? null;
}

function SessionFileExplorer({ session, active }: { session: Session; active: boolean }) {
  const paneCwd = useInspectorPaneCwd(session);
  const live = session.connection?.phase === "ready";
  return (
    <FileExplorer
      key={paneCwd ?? "terminal-cwd"}
      active={active}
      sessionId={session.id}
      rootDir={paneCwd ?? session.dir}
      remotePtyId={session.remote && live ? session.ptyId : undefined}
      transportGeneration={live ? session.transportGeneration : undefined}
      remote={Boolean(session.remote)}
      remoteHost={session.remote ? `${session.remote.user}@${session.remote.host}` : undefined}
    />
  );
}

export function InspectorPanel({ session: terminalSession, onClose, filesOnly = false }: InspectorPanelProps) {
  const t = useT();
  const paneCwd = useInspectorPaneCwd(terminalSession);
  const session = useMemo(
    () => (paneCwd ? { ...terminalSession, dir: paneCwd } : terminalSession),
    [terminalSession, paneCwd],
  );
  const storeTab = useUIStore((s) => s.inspectorTab);
  const setTab = useUIStore((s) => s.setInspectorTab);
  const previewOpened = useUIStore((s) => Boolean(s.inspectorPreviewOpenedSessionIds[session.id]));
  const isRemote = !!session.remote;
  const binding: SessionBindingV1 | null = isRemote && session.ptyId !== undefined && session.transportGeneration
    ? { logicalSessionId: session.id, physicalPtyId: session.ptyId, transportGeneration: session.transportGeneration }
    : null;
  const forwardingBinding = session.connection?.phase === "ready" ? binding : null;
  const tabListRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // The active view's actions (e.g. remote Files) share this one "···" menu.
  const [viewMenuItems, setViewMenuItems] = useState<InspectorMenuItems | null>(null);
  const registerViewMenu = useCallback((items: InspectorMenuItems | null) => setViewMenuItems(() => items), []);
  const hasPreviewSource = hasActivePreviewSource(session.previewSources);
  const transferCount = useTransferStore((s) => {
    const aggregate = s.aggregateBySession.get(session.id);
    return (aggregate?.queued ?? 0) + (aggregate?.running ?? 0);
  });

  const navigation = resolveInspectorNavigation({
    filesOnly,
    isRemote,
    previewAvailable: hasPreviewSource || previewOpened,
    hasInProgressTransfer: transferCount > 0,
    current: storeTab,
  });
  const tab = filesOnly ? "files" : navigation.all.includes(storeTab) ? storeTab : "files";
  const sessions = useSessionsStore((s) => s.sessions);
  const [visitedFiles, setVisitedFiles] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (tab === "files") {
      setVisitedFiles((visited) => visited.has(session.id) ? visited : new Set([...visited, session.id]));
    }
  }, [tab, session.id]);
  const fileSessions = [
    ...sessions.filter((candidate) => candidate.id !== session.id && visitedFiles.has(candidate.id)),
    ...(tab === "files" || visitedFiles.has(session.id) ? [terminalSession] : []),
  ];
  const descriptor = INSPECTOR_TAB_DESCRIPTORS[tab];
  const inspectorScope = resolveInspectorScope(descriptor, session, binding);
  const scopeKey = inspectorScope.kind.replace("-", "_");
  const scopeDescriptionKey = inspectorScope.kind === descriptor.scope
    ? descriptor.descriptionKey
    : `inspector.scope.description.${scopeKey}`;
  const showSourceSummary = tab === "changes" && Boolean(
    currentWorkspaceWorktree(session.workspace)
    || session.workspaceState === "unavailable"
    || (!session.workspace && session.branch),
  );
  const showScopeDescription = showSourceSummary || isRemote;
  // Files and Changes keep the same header height: the titlebar already names the
  // host, so neither repeats it in a separate row (the scope stays in aria-describedby).
  const showContextBar = isRemote && tab !== "files" && tab !== "changes";
  const scopeTitle = `${session.dir}\n${t(scopeDescriptionKey)}`;

  // One row only: measure every primary tab (overflowed ones stay laid out
  // off-flow so they keep a width) and move what does not fit into "…".
  const [overflowTabs, setOverflowTabs] = useState<readonly InspectorTab[]>([]);
  const primaryKey = navigation.primary.join(",");
  useLayoutEffect(() => {
    const list = tabListRef.current;
    if (!list || filesOnly) return;
    const measure = () => {
      const ids = primaryKey.split(",") as InspectorTab[];
      const widths = ids.map((id) => list.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`)?.offsetWidth ?? 0);
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      const { overflow } = fitInspectorTabs(ids, widths, list.clientWidth, tab, gap);
      setOverflowTabs((previous) => previous.join(",") === overflow.join(",") ? previous : overflow);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [filesOnly, primaryKey, tab]);
  const menuTabs = [...navigation.primary.filter((id) => overflowTabs.includes(id)), ...navigation.secondary];
  const viewMenu = tab === "files" ? viewMenuItems : null;
  const menuItems = (): MenuEntry[] => {
    const tabItems: MenuEntry[] = menuTabs.map((id) => ({ id, label: t(INSPECTOR_TAB_DESCRIPTORS[id].titleKey), action: () => selectTab(id) }));
    const viewItems = viewMenu?.() ?? [];
    return viewItems.length && tabItems.length ? [...viewItems, null, ...tabItems] : [...viewItems, ...tabItems];
  };

  useTabIndicator(tabListRef, indicatorRef, tab);

  const selectTab = (nextTab: InspectorTab) => {
    setTab(nextTab, { sessionId: session.id });
  };

  let activePanel: ReactNode;
  switch (tab) {
    case "changes":
      activePanel = <DiffPanel session={session} embedded />;
      break;
    case "transfers":
      activePanel = <TransferCenter inspectorScope={inspectorScope} />;
      break;
    case "forwarding":
      activePanel = (
        <ForwardingPanel
          key={`${session.id}:${forwardingBinding?.physicalPtyId ?? "offline"}:${forwardingBinding?.transportGeneration ?? "none"}`}
          binding={forwardingBinding}
          session={session}
        />
      );
      break;
    case "preview":
      activePanel = <PreviewPanel session={session} />;
      break;
  }

  const handleTabListKeyDown = (event: KeyboardEvent) => {
    const currentId = tabIdFromEventTarget(event.target);
    if (!currentId) return;
    const nextId = resolveRovingTabId(navigation.primary.filter((id) => !overflowTabs.includes(id)), currentId, event.key);
    if (!nextId || nextId === currentId) return;
    event.preventDefault();
    selectTab(nextId as InspectorTab);
    focusTabById(event.currentTarget as HTMLElement, nextId);
  };

  return (
    <div
      className="inspector-root"
      style={{
        width: "100%",
        background: "var(--c-workspace-tools)",
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        overflow: "hidden",
      }}
    >
      <div className="tunara-translucent-layer inspector-toolbar">
        <div
          ref={tabListRef}
          role="tablist"
          aria-label={t("inspector.tab.aria_label")}
          onKeyDown={filesOnly ? undefined : handleTabListKeyDown}
          className={filesOnly ? "inspector-files-tab no-scrollbar" : "inspector-tab-list"}
        >
          {filesOnly ? (
            <SwitcherButton tabId="files" active label={t(INSPECTOR_TAB_DESCRIPTORS.files.titleKey)} onClick={() => {}}>
              {null}
            </SwitcherButton>
          ) : navigation.primary.map((id) => (
            <SwitcherButton
              key={id}
              tabId={id}
              active={tab === id}
              overflow={overflowTabs.includes(id)}
              label={t(INSPECTOR_TAB_DESCRIPTORS[id].titleKey)}
              onClick={() => selectTab(id)}
            >
              {id === "changes" && !!session.changes?.files.length && <span>{session.changes.files.length}</span>}
              {id === "transfers" && transferCount > 0 && <span>{transferCount}</span>}
            </SwitcherButton>
          ))}
          <span ref={indicatorRef} className="inspector-tab-indicator" aria-hidden="true" />
        </div>

        {!filesOnly && (menuTabs.length > 0 || viewMenu) && (
          <PanelIconButton
            className="workspace-reveal-action"
            aria-label={t("inspector.more")}
            title={t("inspector.more")}
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ x: rect.right, y: rect.bottom });
            }}
          >
            <Icon icon={DotsThree} size={18} />
          </PanelIconButton>
        )}
        {onClose && (
          <PanelIconButton
            className="workspace-reveal-action"
            onClick={onClose}
            title={t("diff.close_panel")}
            aria-label={t("diff.close_panel")}
          >
            <CloseIcon size={13} strokeWidth={2.2} />
          </PanelIconButton>
        )}
      </div>

      {menu && <ContextMenu
        position={menu}
        items={menuItems()}
        onClose={() => setMenu(null)}
      />}
      {showContextBar && (
        <div
          className="tunara-translucent-layer"
          id="inspector-context-bar"
        >
          <span
            title={scopeTitle}
            className="inspector-context-badge"
          >
            {session.remote ? `${session.remote.user}@${session.remote.host}` : session.dir.split(/[\\/]/).filter(Boolean).pop() || session.dir}
          </span>
          <span className="inspector-context-spacer" />
          {showSourceSummary && (
            <div className="inspector-source-summary">
              <WorkspaceSourceChip session={session} />
              {!session.workspace && session.branch && (
                <span className="inspector-source-branch">
                  <Icon icon={GitBranch} size={12} /><span className="inspector-source-branch-name">{session.branch}</span>
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {showScopeDescription && (
        <span id="inspector-scope-description" className="sr-only">
          {session.remote ? `${session.remote.user}@${session.remote.host}: ${session.dir}` : session.dir}
        </span>
      )}

      <div
        role="tabpanel"
        id={INSPECTOR_TABPANEL_ID}
        aria-label={t(descriptor.titleKey)}
        aria-describedby={showScopeDescription ? "inspector-scope-description" : undefined}
        className="inspector-panel-content"
      >
        <InspectorMenuSlot.Provider value={filesOnly ? null : registerViewMenu}>
        {fileSessions.map((fileSession) => {
          const active = tab === "files" && fileSession.id === session.id;
          return (
            <Activity key={fileSession.id} mode={active ? "visible" : "hidden"}>
              <SessionFileExplorer session={fileSession} active={active} />
            </Activity>
          );
        })}
        </InspectorMenuSlot.Provider>
        {tab !== "files" && <div
          key={`${tab}:${inspectorScope.key}`}
          data-scope-key={inspectorScope.key}
          className="inspector-panel-content"
        >
          <Suspense fallback={<PanelLoadingState label={t("diff.mini.loading")} />}>
            {activePanel}
          </Suspense>
        </div>}
      </div>
    </div>
  );
}
