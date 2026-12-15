import { memo, useRef, type CSSProperties } from "react";
import { TerminalView } from "./TerminalView";
import type { Session } from "./types";
import { useSessionsStore } from "@/state/sessions";
import { useUIStore } from "@/state/ui";
import { SplitHandle } from "./SplitHandle";
import { useT } from "@/modules/i18n";
import { formatShortcut } from "./formatShortcut";
import { getNumberRecordValue } from "@/state/record-keys";
import { useSessionGitContext } from "./useSessionGitContext";
import { useWorkspaceHydration } from "./useWorkspaceHydration";
import {
  canSplitLayout,
  isReaderPaneId,
  readerPaneId,
  sessionIdFromPaneId,
  splitLayoutGeometry,
  splitLayoutLeafIds,
  splitLayoutSessionIds,
} from "@/modules/session/split-layout";
import { recordTerminalFocusIntent } from "@/modules/terminal/lib/binding-aware-async-action";
import { ReaderPane } from "./ReaderPane";
import { useTerminalGridSize } from "@/modules/terminal/lib/terminal-grid-size";
import { foregroundSshTarget } from "@/modules/session/sidebar-groups";
import { useActiveForwardCount } from "@/modules/ssh/forwarding-bridge";
import { readyBindingForSession } from "@/modules/terminal/lib/connection-state";
import { ArrowsDownUp, CornersIn, CornersOut, GitBranch, Icon, SquareSplitHorizontal, SquareSplitVertical, X } from "@/ui/icons";

function clearPendingInput(id: string) {
  useSessionsStore.getState().updateSession(id, { pendingInput: undefined, pendingInputSubmit: undefined });
}

const TerminalPane = memo(function TerminalPane({
  session,
  isActive,
}: {
  session: Session;
  isActive: boolean;
}) {
  return (
    <div data-terminal-session-id={session.id} className="terminal-pane-div">
      <TerminalView
        key={`${session.id}:${session.terminalMountNonce ?? session.reconnectNonce ?? 0}`}
        sessionId={session.id}
        dir={session.dir}
        active={isActive}
        pendingInput={session.pendingInput}
        pendingInputSubmit={session.pendingInputSubmit}
        onPendingInputConsumed={clearPendingInput}
      />
    </div>
  );
});

interface MainAreaProps {
  sessions: Session[];
  activeSessionId: string;
}

function SplitIcon({ direction }: { direction: "columns" | "rows" | "single" }) {
  const glyph = direction === "rows"
    ? SquareSplitVertical
    : direction === "columns"
      ? SquareSplitHorizontal
      : X;
  return <Icon icon={glyph} size={16} />;
}

function paneRectStyle(
  pane: { x: number; y: number; width: number; height: number },
): CSSProperties {
  const leftInset = pane.x > 0 ? 2.5 : 0;
  const topInset = pane.y > 0 ? 2.5 : 0;
  const rightInset = pane.x + pane.width < 1 ? 2.5 : 0;
  const bottomInset = pane.y + pane.height < 1 ? 2.5 : 0;
  return {
    position: "absolute",
    left: `calc(${pane.x * 100}% + ${leftInset}px)`,
    top: `calc(${pane.y * 100}% + ${topInset}px)`,
    width: `calc(${pane.width * 100}% - ${leftInset + rightInset}px)`,
    height: `calc(${pane.height * 100}% - ${topInset + bottomInset}px)`,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    borderRadius: "var(--r-btn)",
    zIndex: 1,
  };
}

export function MainArea({ sessions, activeSessionId }: MainAreaProps) {
  const t = useT();
  const splitHorizontalShortcut = useUIStore((s) => s.keybindings.splitHorizontal);
  const splitVerticalShortcut = useUIStore((s) => s.keybindings.splitVertical);
  const active = sessions.find((s) => s.id === activeSessionId) ?? sessions[0];
  const activeIsRemote = Boolean(active?.remote);
  const nonce = useSessionsStore((s) => active ? getNumberRecordValue(s.gitNonce, active.id) : 0);
  const launchedSessionIds = useSessionsStore((s) => s.launchedSessionIds);
  const split = useUIStore((s) => s.split);
  const focusedPaneId = useUIStore((s) => s.focusedPaneId);
  const paneZoomed = useUIStore((s) => s.paneZoomed);
  const readers = useUIStore((s) => s.readers);
  const splitContainerRef = useRef<HTMLDivElement>(null);

  const activeId = active?.id;
  const activeDir = active?.dir;
  const activePtyId = active?.ptyId;
  const activeRemoteKey = active?.remote
    ? `${active.remote.host}:${active.remote.port}`
    : undefined;

  const remote = useSessionGitContext({
    activeId,
    activeDir,
    activePtyId,
    activeIsRemote,
    activeRemoteKey,
    activeTransportGeneration: active?.transportGeneration,
    nonce,
  });
  useWorkspaceHydration(sessions, activeId);

  function compactPath(path: string): string {
    const normalized = path
      .replace(/^\/(Users|home)\/[^/]+/, "~")
      .replace(/^[A-Za-z]:\\Users\\[^\\]+/, "~");
    if (normalized.length <= 48) return normalized;
    const parts = normalized.split(/[/\\]/).filter(Boolean);
    if (parts.length <= 3) return normalized;
    return `${parts[0]}/.../${parts.slice(-2).join("/")}`;
  }

  const isSplit = split.root !== null;
  const canSplit = canSplitLayout(split);
  const splitGeometry = splitLayoutGeometry(split);
  const leafIds = splitLayoutLeafIds(split);
  const effectiveFocusedPaneId = focusedPaneId && leafIds.includes(focusedPaneId)
    ? focusedPaneId
    : (isSplit ? (leafIds.includes(activeSessionId) ? activeSessionId : leafIds[leafIds.length - 1] ?? activeSessionId) : activeSessionId);
  const activeZoomedPaneId = isSplit && paneZoomed ? effectiveFocusedPaneId : null;

  const mountedIdsForRender = new Set(Object.keys(launchedSessionIds));
  const mountedSessions = sessions.filter((s) => mountedIdsForRender.has(s.id));
  const readerSessionIds = new Set([
    ...Object.keys(readers),
    ...leafIds.filter(isReaderPaneId).map(sessionIdFromPaneId),
  ]);

  const FULL_PANE_STYLE: CSSProperties = {
    position: "absolute",
    inset: 0,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
    zIndex: 2,
  };

  function terminalWrapperStyle(s: Session): CSSProperties {
    if (activeZoomedPaneId) {
      return activeZoomedPaneId === s.id ? FULL_PANE_STYLE : { display: "none" };
    }
    const pane = splitGeometry.panes[s.id];
    if (isSplit && pane) {
      return paneRectStyle(pane);
    }
    if (!isSplit && s.id === activeSessionId) {
      return {
        position: "absolute",
        inset: 0,
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
        minHeight: 0,
        zIndex: 1,
      };
    }
    return { display: "none" };
  }

  function readerWrapperStyle(sessionId: string): CSSProperties {
    const id = readerPaneId(sessionId);
    if (activeZoomedPaneId) {
      return activeZoomedPaneId === id ? FULL_PANE_STYLE : { display: "none" };
    }
    const pane = splitGeometry.panes[id];
    if (isSplit && pane) {
      return paneRectStyle(pane);
    }
    return { display: "none" };
  }

  const gridSize = useTerminalGridSize(active?.id);
  const sshTarget = active ? foregroundSshTarget(active) : null;
  const forwardCount = useActiveForwardCount(readyBindingForSession(active));
  const phase = active?.connection?.phase;
  const connectionTone = !active?.remote || phase === "ready" ? "ok" : phase === "failed" || phase === "disconnected" || phase === "exited" ? "err" : "warn";
  return (
    <div
      data-terminal-canvas="workspace"
      className="main-area-div"
    >
      <div ref={splitContainerRef} className="main-area-div-2">
        {mountedSessions.map((s) => (
          <div
            key={s.id}
            onPointerDownCapture={() => {
              recordTerminalFocusIntent(s.id);
              useUIStore.getState().setFocusedPaneId(s.id);
              if (s.id !== useSessionsStore.getState().activeSessionId) useSessionsStore.getState().setActive(s.id);
            }}
            onClick={() => {
              useUIStore.getState().setFocusedPaneId(s.id);
              if (s.id !== activeSessionId) useSessionsStore.getState().setActive(s.id);
            }}
            className={isSplit && !activeZoomedPaneId ? "pane-focus-ring" : undefined}
            data-pane-active={isSplit && !activeZoomedPaneId && effectiveFocusedPaneId === s.id ? splitGeometry.panes[s.id]?.parentDirection : undefined}
            data-pane-unfocused={isSplit && !activeZoomedPaneId && effectiveFocusedPaneId !== s.id ? "true" : undefined}
            style={terminalWrapperStyle(s)}
          >
            <TerminalPane session={s} isActive={effectiveFocusedPaneId === s.id} />
          </div>
        ))}
        {mountedSessions.filter((s) => readerSessionIds.has(s.id)).map((s) => (
          <div
            key={readerPaneId(s.id)}
            onPointerDownCapture={() => {
              useUIStore.getState().setFocusedPaneId(readerPaneId(s.id));
              if (s.id !== useSessionsStore.getState().activeSessionId) useSessionsStore.getState().setActive(s.id);
            }}
            onClick={() => {
              useUIStore.getState().setFocusedPaneId(readerPaneId(s.id));
              if (s.id !== activeSessionId) useSessionsStore.getState().setActive(s.id);
            }}
            className={!activeZoomedPaneId ? "pane-focus-ring" : undefined}
            data-pane-active={!activeZoomedPaneId && effectiveFocusedPaneId === readerPaneId(s.id) ? splitGeometry.panes[readerPaneId(s.id)]?.parentDirection : undefined}
            data-pane-unfocused={isSplit && !activeZoomedPaneId && effectiveFocusedPaneId !== readerPaneId(s.id) ? "true" : undefined}
            style={readerWrapperStyle(s.id)}
          >
            <ReaderPane session={s} active={effectiveFocusedPaneId === readerPaneId(s.id)} />
          </div>
        ))}
        {!activeZoomedPaneId && splitGeometry.handles.map((handle) => (
          <SplitHandle
            key={handle.path}
            direction={handle.direction}
            path={handle.path}
            ratio={handle.ratio}
            nodeRect={handle.nodeRect}
            containerRef={splitContainerRef}
          />
        ))}
      </div>

      <div
        className="tunara-statusbar main-area-div-3"
        
      >
        <button
          type="button"
          className="main-area-span statusbar-path"
          title={active?.dir ? `${active.dir} · ${t("statusbar.open_in_files")}` : undefined}
          disabled={!active}
          onClick={() => {
            if (!active) return;
            const ui = useUIStore.getState();
            ui.setPanelVisible(true);
            ui.setInspectorTab("files", { sessionId: active.id });
          }}
        >
          {sshTarget ?? compactPath(active?.dir ?? "")}
        </button>
        {active && (
          <span className="statusbar-meta" data-tone={connectionTone}>
            <span aria-hidden="true" className="statusbar-meta-dot" />
            {/* The titlebar already says SSH; a ready session shows its live forwards instead. */}
            {forwardCount !== null
              ? <span title={t("forwarding.title")}>{t("statusbar.forwards", { count: forwardCount })}</span>
              : active.remote || sshTarget ? t("workspace.ssh") : t("statusbar.local")}
            {gridSize && <span className="statusbar-meta-size">{gridSize.cols}×{gridSize.rows}</span>}
          </span>
        )}

        {active?.branch && (
          <>
        <span aria-hidden="true" className="main-area-span-2" />

        <span className="main-area-span-3">
          <Icon icon={GitBranch} size={12} />
          <span className="statusbar-branch-name">{active.branch}</span>
        </span>
          </>
        )}

        {remote?.state === "ok" && (remote.ahead > 0 || remote.behind > 0) && (
          <span className="main-area-span-4">
            {remote.ahead > 0 && (
              <span className="main-area-span-5">↑{remote.ahead}</span>
            )}
            {remote.behind > 0 && (
              <span className="main-area-span-6">↓{remote.behind}</span>
            )}
          </span>
        )}

        <span className="main-area-span-7" />

        <div className="main-area-div-4">
            <>
              <button
                type="button"
                onClick={() => useSessionsStore.getState().splitWithNewSession("horizontal")}
                disabled={!canSplit}
                title={`${t("split.horizontal")} ${formatShortcut(splitHorizontalShortcut)}`}
                aria-label={t("split.horizontal")}
                style={{
                  width: 28,
                  height: "var(--h-btn-sm)",
                  border: "none",
                  background: "transparent",
                  cursor: canSplit ? "pointer" : "default",
                  opacity: canSplit ? 1 : 0.4,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: "var(--r-btn)",
                }}
                className="hover-bg"
              >
                <SplitIcon direction="columns" />
              </button>
              <button
                type="button"
                onClick={() => useSessionsStore.getState().splitWithNewSession("vertical")}
                disabled={!canSplit}
                title={`${t("split.vertical")} ${formatShortcut(splitVerticalShortcut)}`}
                aria-label={t("split.vertical")}
                style={{
                  width: 28,
                  height: "var(--h-btn-sm)",
                  border: "none",
                  background: "transparent",
                  cursor: canSplit ? "pointer" : "default",
                  opacity: canSplit ? 1 : 0.4,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: "var(--r-btn)",
                }}
                className="hover-bg"
              >
                <SplitIcon direction="rows" />
              </button>
            </>
            {isSplit && (
              <>
              <span aria-hidden="true" className="main-area-span-8" />
              <button
                type="button"
                onClick={() => useUIStore.getState().toggleZoomPane()}
                title={`${t(activeZoomedPaneId ? "split.unzoom" : "split.zoom")} ${formatShortcut("Mod+Shift+Enter")}`}
                aria-label={t(activeZoomedPaneId ? "split.unzoom" : "split.zoom")}
                aria-pressed={Boolean(activeZoomedPaneId)}
                className="hover-bg main-area-button"
                style={activeZoomedPaneId ? { color: "var(--c-accent-text)", background: "var(--c-accent-bg-light)" } : undefined}
              >
                <Icon icon={activeZoomedPaneId ? CornersIn : CornersOut} size={14} />
              </button>
              <button
                type="button"
                onClick={() => useUIStore.getState().equalizeSplits()}
                title={t("split.equalize")}
                aria-label={t("split.equalize")}
                className="hover-bg main-area-button"
              >
                <Icon icon={ArrowsDownUp} size={14} />
              </button>
              <button
                type="button"
                onClick={() => {
                  const ui = useUIStore.getState();
                  const firstPaneId = splitLayoutSessionIds(ui.split)[0];
                  if (firstPaneId) useSessionsStore.getState().setActive(firstPaneId);
                  ui.closeSplit();
                }}
                title={t("split.close")}
                aria-label={t("split.close")}
                className="hover-bg main-area-button"
              >
                <SplitIcon direction="single" />
              </button>
              </>
            )}
        </div>
      </div>
    </div>
  );
}
