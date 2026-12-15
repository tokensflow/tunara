import type React from "react";
import { useEffect, useRef, useState, useMemo } from "react";
import { deriveTitle, type Session } from "../types";
import { autoTitleCollides } from "@/modules/session/default-title";
import { useSessionsStore } from "@/state/sessions";
import { DEFAULT_SETTINGS, useUIStore, type InspectorTab } from "@/state/ui";
import { SearchIcon } from "../shared";
import {
  AlignLeftSimple,
  AppWindow,
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowsDownUp,
  BellSimple,
  ClipboardText,
  CopySimple,
  DownloadSimple,
  FolderSimple,
  FolderSimplePlus,
  Gear,
  HardDrives,
  Icon,
  List,
  MagnifyingGlass,
  NotePencil,
  Plus,
  PushPin,
  ShareNetwork,
  SidebarSimple,
  SquareSplitHorizontal,
  SquareSplitVertical,
  Terminal,
  TerminalWindow,
  TextT,
  X,
} from "@/ui/icons";
import { formatShortcut } from "../formatShortcut";
import { isMac } from "../lib/platform";
import { filterCommandPaletteItems, parseCommandPaletteQuery, rankCommandPaletteItems, type CommandPaletteScope } from "./command-palette-filter";
import { collectRecentTerminalCommands, collectRecentTerminalDirs } from "./command-palette-recents";
import { useT } from "@/modules/i18n";
import { translationsOf } from "@/modules/i18n/core";
import {
  PaletteEmpty,
  PaletteFooter,
  PaletteHeader,
  PaletteInput,
  PaletteList,
  PaletteShell,
  usePaletteFooterHints,
} from "./PaletteShell";
import { openNewTerminalDirectoryDialog } from "@/modules/session/new-terminal-directory";
import { sessionIdFromPaneId, splitFocusTarget, type SplitFocusDirection } from "@/modules/session/split-layout";
import { copyActiveTerminal, openTerminalMenu, revealSessionAttention, safePasteActiveTerminal } from "@/modules/terminal/lib/terminal-action-registry";
import { herdrAttention } from "@/state/multiplexer-status";
import { nextAttentionSessionId } from "@/modules/session/session-attention";
import { sshCardConnectionPhase, sshEndpointLabel } from "@/modules/session/sidebar-groups";
import { requestTerminalScrollbackExport } from "@/modules/terminal/lib/terminal-export-file";

interface Command {
  id: string;
  label: string;
  keywords?: string[];
  subtitle?: string;
  shortcut?: string;
  icon?: React.ReactNode;
  action: () => void;
  section: string;
  scopes: CommandPaletteScope[];
  originalIndex: number;
}

function PaletteIcon({ icon }: { icon: typeof Terminal }) {
  return <Icon icon={icon} size={14} />;
}

const PALETTE_SECTION_KEYS = ["recent", "session", "terminal", "layout", "files", "ssh", "app"] as const;

function orderPaletteCommands(items: Command[], sectionOrder: readonly string[]): Command[] {
  const bySection = new Map<string, Command[]>();
  for (const item of items) {
    const list = bySection.get(item.section) ?? [];
    list.push(item);
    bySection.set(item.section, list);
  }
  const ordered: Command[] = [];
  for (const section of sectionOrder) {
    ordered.push(...(bySection.get(section) ?? []));
    bySection.delete(section);
  }
  for (const leftover of bySection.values()) ordered.push(...leftover);
  return ordered;
}

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const executingRef = useRef(false);
  const footerHints = usePaletteFooterHints();

  const sessions = useSessionsStore((s) => s.sessions);
  const activeSessionId = useSessionsStore((s) => s.activeSessionId);
  const recentDirs = useSessionsStore((s) => s.recentDirs);
  const recentCommands = useSessionsStore((s) => s.recentCommands);
  const setActive = useSessionsStore((s) => s.setActive);
  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;
  const uiStore = useUIStore;
  const usage = useUIStore((s) => s.commandUsage);
  const keybindings = useUIStore((s) => s.keybindings);

  // Stable identity so the commands useMemo below can list it as a dependency
  // without invalidating on every render; it only reads store state at call
  // time plus the language-scoped `t`.
  const commands = useMemo((): Command[] => {
    const cmds: Command[] = [];
    let idx = 0;
    const labelled = (key: string) => ({ label: t(key), keywords: translationsOf(key) });
    const section = {
      recent: t("palette.section.recent"),
      terminal: t("palette.section.terminal"),
      layout: t("palette.section.layout"),
      files: t("palette.section.files"),
      ssh: t("palette.section.ssh"),
      app: t("palette.section.app"),
      session: t("palette.section.session"),
    };

    [...sessions]
      .filter((s: Session) => s.id !== activeSessionId)
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
      .forEach((s: Session) => {
        const loginShell = useUIStore.getState().loginShell;
        const { primary, subtitle } = deriveTitle(s, { loginShell, numbered: autoTitleCollides(s, sessions, { loginShell }) });
        const phase = sshCardConnectionPhase(s);
        cmds.push({
          id: `switch-${s.id}`,
          label: primary,
          subtitle: s.remote ? [
            phase && t(`connection.phase.${phase}`),
            s.remote.route ? `${sshEndpointLabel(s.remote.route.jump)} → ${sshEndpointLabel(s.remote)}` : sshEndpointLabel(s.remote),
            subtitle,
          ].filter(Boolean).join(" · ") : subtitle,
          icon: s.pinned ? <PaletteIcon icon={PushPin} /> : <PaletteIcon icon={Terminal} />,
          section: section.session,
          scopes: ["session"],
          originalIndex: idx++,
          action: () => {
            setActive(s.id);
            uiStore.getState().showTerminal();
            uiStore.getState().recordCommandUse(`switch-${s.id}`);
            onClose();
          },
        });
      });

    cmds.push({
      id: "new-terminal",
      ...labelled("common.new_terminal"),
      shortcut: formatShortcut(keybindings.newTerminal),
      icon: <PaletteIcon icon={Plus} />,
      section: section.terminal,
      scopes: ["action", "terminal"],
      originalIndex: idx++,
      action: () => {
        uiStore.getState().recordCommandUse("new-terminal");
        uiStore.getState().showTerminal();
        useSessionsStore.getState().newTerminal();
        onClose();
      },
    });

    cmds.push({
      id: "new-terminal-directory",
      ...labelled("palette.cmd.new_terminal_in_directory"),
      icon: <PaletteIcon icon={FolderSimple} />,
      section: section.terminal,
      scopes: ["action", "terminal"],
      originalIndex: idx++,
      action: () => {
        uiStore.getState().recordCommandUse("new-terminal-directory");
        onClose();
        void openNewTerminalDirectoryDialog();
      },
    });

    cmds.push({
      id: "global-terminal-search",
      ...labelled("palette.cmd.global_terminal_search"),
      shortcut: formatShortcut(keybindings.globalTerminalSearch),
      icon: <PaletteIcon icon={MagnifyingGlass} />,
      section: section.terminal,
      scopes: ["action", "terminal"],
      originalIndex: idx++,
      action: () => {
        uiStore.getState().recordCommandUse("global-terminal-search");
        uiStore.getState().setOverlay("terminal-search");
      },
    });

    cmds.push({
      id: "open-ssh-hosts",
      ...labelled("palette.cmd.open_ssh_hosts"),
      icon: <PaletteIcon icon={HardDrives} />,
      section: section.ssh,
      scopes: ["action", "ssh"],
      originalIndex: idx++,
      action: () => {
        uiStore.getState().recordCommandUse("open-ssh-hosts");
        uiStore.getState().openSshHosts();
        onClose();
      },
    });

    cmds.push({
      id: "new-ssh-session",
      ...labelled("palette.cmd.new_ssh_session"),
      icon: <PaletteIcon icon={TerminalWindow} />,
      section: section.ssh,
      scopes: ["action", "ssh"],
      originalIndex: idx++,
      action: () => {
        uiStore.getState().recordCommandUse("new-ssh-session");
        uiStore.getState().openSshConnect();
      },
    });

    if (activeSession?.remote) {
      cmds.push({
        id: "duplicate-ssh-host",
        ...labelled("palette.cmd.duplicate_ssh_host"),
        icon: <PaletteIcon icon={TerminalWindow} />,
        section: section.ssh,
        scopes: ["action", "ssh"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse("duplicate-ssh-host");
          useSessionsStore.getState().duplicateOnHost(activeSession.id);
          onClose();
        },
      });
    }

    cmds.push({
      id: "focus-latest-attention",
      ...labelled("palette.cmd.focus_latest_attention"),
      shortcut: formatShortcut(keybindings.focusLatestAttention),
      icon: <PaletteIcon icon={BellSimple} />,
      section: section.session,
      scopes: ["action", "session"],
      originalIndex: idx++,
      action: () => {
        const sessionsState = useSessionsStore.getState();
        const target = nextAttentionSessionId(sessionsState.sessions, sessionsState.activeSessionId, herdrAttention(sessionsState.sessions));
        uiStore.getState().recordCommandUse("focus-latest-attention");
        if (!target) {
          onClose();
          return;
        }
        sessionsState.setActive(target);
        uiStore.getState().showTerminal();
        onClose();
        revealSessionAttention(target);
      },
    });

    if (activeSession) {
      cmds.push({
        id: "copy-terminal-selection",
        ...labelled("palette.cmd.copy_selection"),
        shortcut: formatShortcut(keybindings.copySelection),
        icon: <PaletteIcon icon={CopySimple} />,
        section: section.terminal,
        scopes: ["action", "terminal"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse("copy-terminal-selection");
          copyActiveTerminal(activeSession.id);
          onClose();
        },
      });

      cmds.push({
        id: "safe-paste-terminal",
        ...labelled("palette.cmd.safe_paste"),
        shortcut: formatShortcut(keybindings.safePaste),
        icon: <PaletteIcon icon={ClipboardText} />,
        section: section.terminal,
        scopes: ["action", "terminal"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse("safe-paste-terminal");
          void safePasteActiveTerminal(activeSession.id);
          onClose();
        },
      });

      cmds.push({
        id: "open-terminal-menu",
        ...labelled("palette.cmd.open_terminal_menu"),
        // Shift+F10 is the Windows/Linux context-menu key; macOS has no such
        // chord, so show one there only when the user configured it.
        ...(keybindings.terminalMenu || !isMac ? { shortcut: formatShortcut(keybindings.terminalMenu || "Shift+F10") } : {}),
        icon: <PaletteIcon icon={List} />,
        section: section.terminal,
        scopes: ["action", "terminal"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse("open-terminal-menu");
          onClose();
          globalThis.setTimeout(() => { openTerminalMenu(activeSession.id); }, 0);
        },
      });

      cmds.push({
        id: "export-scrollback",
        ...labelled("palette.cmd.export_scrollback"),
        icon: <PaletteIcon icon={DownloadSimple} />,
        section: section.terminal,
        scopes: ["action", "terminal"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse("export-scrollback");
          requestTerminalScrollbackExport(activeSession.id);
          onClose();
        },
      });

      const openInspectorTab = (tab: InspectorTab, usageId: string) => {
        uiStore.getState().recordCommandUse(usageId);
        uiStore.getState().setPanelVisible(true);
        uiStore.getState().setInspectorTab(tab, { sessionId: activeSession.id });
        onClose();
      };
      const activeIsLocal = !activeSession.remote;

      if (activeIsLocal) {
        cmds.push({
          id: "new-terminal-current-dir",
          ...labelled("palette.cmd.new_terminal_current_dir"),
          subtitle: activeSession.dir,
          icon: <PaletteIcon icon={FolderSimplePlus} />,
          section: section.terminal,
          scopes: ["action", "terminal"],
          originalIndex: idx++,
          action: () => {
            uiStore.getState().recordCommandUse("new-terminal-current-dir");
            uiStore.getState().showTerminal();
            useSessionsStore.getState().newTerminalInDir(activeSession.dir);
            onClose();
          },
        });
      }

      for (const entry of collectRecentTerminalDirs(recentDirs, activeSession.dir)) {
        cmds.push({
          id: `new-terminal-recent-dir-${entry.dir}`,
          label: t("palette.cmd.new_terminal_in_dir", { label: entry.label }),
          subtitle: entry.dir,
          icon: <PaletteIcon icon={FolderSimple} />,
          section: section.recent,
          scopes: ["action", "terminal", "recent"],
          originalIndex: idx++,
          action: () => {
            uiStore.getState().recordCommandUse(`new-terminal-recent-dir-${entry.dir}`);
            uiStore.getState().showTerminal();
            useSessionsStore.getState().newTerminalInDir(entry.dir);
            onClose();
          },
        });
      }

      if (activeIsLocal) {
        for (const entry of collectRecentTerminalCommands(recentCommands, activeSession.lastCommand)) {
          cmds.push({
            id: `new-terminal-recent-command-${entry.command}`,
            label: t("palette.cmd.fill_recent_command", { label: entry.label }),
            subtitle: activeSession.dir,
            icon: <PaletteIcon icon={Terminal} />,
            section: section.recent,
            scopes: ["action", "terminal", "recent"],
            originalIndex: idx++,
            action: () => {
              uiStore.getState().recordCommandUse(`new-terminal-recent-command-${entry.command}`);
              useSessionsStore.getState().newTerminalWithInput(entry.command, activeSession.dir);
              onClose();
            },
          });
        }
      }

      // Remote sessions have no local Git working tree, so don't show the
      // current-session refresh command as a dead affordance.
      if (activeIsLocal) {
        cmds.push({
          id: "refresh-git-current",
          ...labelled("palette.cmd.refresh_git_current"),
          subtitle: activeSession.dir,
          icon: <PaletteIcon icon={ArrowClockwise} />,
          section: section.files,
          scopes: ["action", "files"],
          originalIndex: idx++,
          action: () => {
            uiStore.getState().recordCommandUse("refresh-git-current");
            useSessionsStore.getState().refreshGit(activeSession.id);
            onClose();
          },
        });
      }

      cmds.push({
        id: "open-session-changes",
        ...labelled("palette.cmd.open_session_changes"),
        icon: <PaletteIcon icon={AlignLeftSimple} />,
        section: section.files,
        scopes: ["action", "files"],
        originalIndex: idx++,
        action: () => openInspectorTab("changes", "open-session-changes"),
      });

      cmds.push({
        id: "open-session-files",
        ...labelled("palette.cmd.open_session_files"),
        icon: <PaletteIcon icon={FolderSimple} />,
        section: section.files,
        scopes: ["action", "files"],
        originalIndex: idx++,
        action: () => openInspectorTab("files", "open-session-files"),
      });

      cmds.push({
        id: "open-session-preview",
        ...labelled("palette.cmd.open_session_preview"),
        icon: <PaletteIcon icon={AppWindow} />,
        section: section.files,
        scopes: ["action", "files"],
        originalIndex: idx++,
        action: () => openInspectorTab("preview", "open-session-preview"),
      });

      if (activeSession.remote) {
        cmds.push({
          id: "open-session-transfers",
          ...labelled("palette.cmd.open_session_transfers"),
          icon: <PaletteIcon icon={ArrowsDownUp} />,
          section: section.ssh,
          scopes: ["action", "ssh"],
          originalIndex: idx++,
          action: () => openInspectorTab("transfers", "open-session-transfers"),
        });
        cmds.push({
          id: "open-session-forwarding",
          ...labelled("palette.cmd.open_session_forwarding"),
          icon: <PaletteIcon icon={ShareNetwork} />,
          section: section.ssh,
          scopes: ["action", "ssh"],
          originalIndex: idx++,
          action: () => openInspectorTab("forwarding", "open-session-forwarding"),
        });
      }

      cmds.push({
        id: activeSession.pinned ? "unpin-current-session" : "pin-current-session",
        ...labelled(activeSession.pinned ? "palette.cmd.unpin_current_session" : "palette.cmd.pin_current_session"),
        icon: <PaletteIcon icon={PushPin} />,
        section: section.session,
        scopes: ["action", "session"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse(activeSession.pinned ? "unpin-current-session" : "pin-current-session");
          useSessionsStore.getState().togglePinnedSession(activeSession.id);
          onClose();
        },
      });

      cmds.push({
        id: "rename-current-session",
        ...labelled("palette.cmd.rename_current_session"),
        icon: <PaletteIcon icon={NotePencil} />,
        section: section.session,
        scopes: ["action", "session"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse("rename-current-session");
          useSessionsStore.getState().startRenaming(activeSession.id);
          onClose();
        },
      });

      cmds.push({
        id: "close-current-session",
        ...labelled("palette.cmd.close_current_session"),
        shortcut: formatShortcut(keybindings.closeSession),
        icon: <PaletteIcon icon={X} />,
        section: section.session,
        scopes: ["action", "session"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse("close-current-session");
          useSessionsStore.getState().closeSession(activeSession.id, { confirmToast: true });
          onClose();
        },
      });
    }

    cmds.push({
      id: "toggle-sidebar",
      ...labelled("palette.cmd.toggle_sidebar"),
      shortcut: formatShortcut(keybindings.toggleSidebar),
      icon: <PaletteIcon icon={SidebarSimple} />,
      section: section.layout,
      scopes: ["action", "layout"],
      originalIndex: idx++,
      action: () => { uiStore.getState().recordCommandUse("toggle-sidebar"); uiStore.getState().toggleSidebar(); onClose(); },
    });

    cmds.push({
      id: "toggle-panel",
      ...labelled("palette.cmd.toggle_panel"),
      shortcut: formatShortcut(keybindings.togglePanel),
      icon: <Icon icon={SidebarSimple} size={14} mirrored />,
      section: section.layout,
      scopes: ["action", "layout"],
      originalIndex: idx++,
      action: () => { uiStore.getState().recordCommandUse("toggle-panel"); uiStore.getState().togglePanel(); onClose(); },
    });

    cmds.push({
      id: "split-horizontal",
      ...labelled("palette.cmd.split_horizontal"),
      shortcut: formatShortcut(keybindings.splitHorizontal),
      icon: <PaletteIcon icon={SquareSplitHorizontal} />,
      section: section.layout,
      scopes: ["action", "layout"],
      originalIndex: idx++,
      action: () => {
        uiStore.getState().recordCommandUse("split-horizontal");
        useSessionsStore.getState().splitWithNewSession("horizontal");
        onClose();
      },
    });

    cmds.push({
      id: "split-vertical",
      ...labelled("palette.cmd.split_vertical"),
      shortcut: formatShortcut(keybindings.splitVertical),
      icon: <PaletteIcon icon={SquareSplitVertical} />,
      section: section.layout,
      scopes: ["action", "layout"],
      originalIndex: idx++,
      action: () => {
        uiStore.getState().recordCommandUse("split-vertical");
        useSessionsStore.getState().splitWithNewSession("vertical");
        onClose();
      },
    });

    if (uiStore.getState().split.root) {
      cmds.push({
        id: "split-zoom",
        ...labelled("palette.cmd.split_zoom"),
        shortcut: formatShortcut("Mod+Shift+Enter"),
        icon: <PaletteIcon icon={SquareSplitHorizontal} />,
        section: section.layout,
        scopes: ["action", "layout"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse("split-zoom");
          uiStore.getState().toggleZoomPane();
          onClose();
        },
      });
      cmds.push({
        id: "split-equalize",
        ...labelled("palette.cmd.split_equalize"),
        icon: <PaletteIcon icon={SquareSplitVertical} />,
        section: section.layout,
        scopes: ["action", "layout"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse("split-equalize");
          uiStore.getState().equalizeSplits();
          onClose();
        },
      });
    }

    const focusPane = (direction: SplitFocusDirection, usageId: string) => {
      const ui = uiStore.getState();
      const st = useSessionsStore.getState();
      ui.recordCommandUse(usageId);
      const origin = ui.focusedPaneId ?? st.activeSessionId;
      const target = splitFocusTarget(ui.split, origin, direction);
      if (target) {
        st.setActive(sessionIdFromPaneId(target));
        ui.setFocusedPaneId(target);
        ui.showTerminal();
      }
      onClose();
    };

    cmds.push({
      id: "focus-pane-left",
      ...labelled("palette.cmd.focus_pane_left"),
      shortcut: formatShortcut(keybindings.focusSplitLeft),
      icon: <PaletteIcon icon={ArrowLeft} />,
      section: section.layout,
      scopes: ["action", "layout"],
      originalIndex: idx++,
      action: () => focusPane("left", "focus-pane-left"),
    });
    cmds.push({
      id: "focus-pane-right",
      ...labelled("palette.cmd.focus_pane_right"),
      shortcut: formatShortcut(keybindings.focusSplitRight),
      icon: <PaletteIcon icon={ArrowRight} />,
      section: section.layout,
      scopes: ["action", "layout"],
      originalIndex: idx++,
      action: () => focusPane("right", "focus-pane-right"),
    });
    cmds.push({
      id: "focus-pane-up",
      ...labelled("palette.cmd.focus_pane_up"),
      shortcut: formatShortcut(keybindings.focusSplitUp),
      icon: <PaletteIcon icon={ArrowUp} />,
      section: section.layout,
      scopes: ["action", "layout"],
      originalIndex: idx++,
      action: () => focusPane("up", "focus-pane-up"),
    });
    cmds.push({
      id: "focus-pane-down",
      ...labelled("palette.cmd.focus_pane_down"),
      shortcut: formatShortcut(keybindings.focusSplitDown),
      icon: <PaletteIcon icon={ArrowDown} />,
      section: section.layout,
      scopes: ["action", "layout"],
      originalIndex: idx++,
      action: () => focusPane("down", "focus-pane-down"),
    });

    cmds.push({
      id: "font-size-up",
      ...labelled("palette.cmd.font_size_up"),
      shortcut: formatShortcut(keybindings.fontSizeUp),
      icon: <PaletteIcon icon={TextT} />,
      section: section.app,
      scopes: ["action", "app"],
      originalIndex: idx++,
      action: () => {
        const ui = uiStore.getState();
        ui.recordCommandUse("font-size-up");
        ui.setFontSize(ui.fontSize + 1);
        onClose();
      },
    });
    cmds.push({
      id: "font-size-down",
      ...labelled("palette.cmd.font_size_down"),
      shortcut: formatShortcut(keybindings.fontSizeDown),
      icon: <PaletteIcon icon={TextT} />,
      section: section.app,
      scopes: ["action", "app"],
      originalIndex: idx++,
      action: () => {
        const ui = uiStore.getState();
        ui.recordCommandUse("font-size-down");
        ui.setFontSize(ui.fontSize - 1);
        onClose();
      },
    });
    cmds.push({
      id: "font-size-reset",
      ...labelled("palette.cmd.font_size_reset"),
      shortcut: formatShortcut(keybindings.fontSizeReset),
      icon: <PaletteIcon icon={ArrowCounterClockwise} />,
      section: section.app,
      scopes: ["action", "app"],
      originalIndex: idx++,
      action: () => {
        const ui = uiStore.getState();
        ui.recordCommandUse("font-size-reset");
        ui.setFontSize(DEFAULT_SETTINGS.fontSize);
        onClose();
      },
    });

    cmds.push({
      id: "settings",
      ...labelled("common.settings"),
      shortcut: formatShortcut(keybindings.openSettings),
      icon: <PaletteIcon icon={Gear} />,
      section: section.app,
      scopes: ["action", "app"],
      originalIndex: idx++,
      action: () => { uiStore.getState().recordCommandUse("settings"); uiStore.getState().openSettings(); },
    });

    cmds.push({
      id: "refresh-all-git",
      ...labelled("palette.cmd.refresh_all_git"),
      icon: <PaletteIcon icon={ArrowClockwise} />,
      section: section.files,
      scopes: ["action", "files"],
      originalIndex: idx++,
      action: () => {
        uiStore.getState().recordCommandUse("refresh-all-git");
        const st = useSessionsStore.getState();
        st.sessions.forEach((s) => {
          if (!s.remote) st.refreshGit(s.id);
        });
        onClose();
      },
    });

    if (sessions.length > 1) {
      cmds.push({
        id: "close-all-sessions",
        ...labelled("palette.cmd.close_all_sessions"),
        icon: <PaletteIcon icon={X} />,
        section: section.session,
        scopes: ["action", "session"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse("close-all-sessions");
          const st = useSessionsStore.getState();
          st.closeSessions(st.sessions.map((s) => s.id), {
            toastSubtitle: t("palette.toast.running_need_confirm"),
          });
          onClose();
        },
      });

      cmds.push({
        id: "close-other-sessions",
        ...labelled("palette.cmd.close_other_sessions"),
        icon: <PaletteIcon icon={X} />,
        section: section.session,
        scopes: ["action", "session"],
        originalIndex: idx++,
        action: () => {
          uiStore.getState().recordCommandUse("close-other-sessions");
          const st = useSessionsStore.getState();
          st.closeSessions(st.sessions.filter((s) => s.id !== activeSessionId).map((s) => s.id), {
            toastSubtitle: t("palette.toast.other_running_need_confirm"),
          });
          onClose();
        },
      });
    }

    return cmds;
  }, [sessions, activeSessionId, activeSession, recentDirs, recentCommands, setActive, onClose, uiStore, keybindings, t]);

  const parsedQuery = parseCommandPaletteQuery(query);
  const filtered = filterCommandPaletteItems(commands, parsedQuery);
  const allRanked = rankCommandPaletteItems(filtered, parsedQuery, usage);
  const sectionOrder = PALETTE_SECTION_KEYS.map((key) => t(`palette.section.${key}`));
  const ranked = orderPaletteCommands(allRanked, query.trim() ? [] : sectionOrder);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    setSelectedIndex((index) => ranked.length === 0 ? 0 : Math.min(index, ranked.length - 1));
  }, [ranked.length]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const selected = el.querySelector(`[data-cmd-index="${selectedIndex}"]`) as HTMLElement | null;
    selected?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  const execute = (command: Command | undefined) => {
    if (!command || executingRef.current) return;
    executingRef.current = true;
    try {
      command.action();
    } catch (error) {
      executingRef.current = false;
      throw error;
    }
  };

  function handleKeyDown(e: React.KeyboardEvent) {
    // 中文/日文/韩文 IME 合成期间，Arrow / Enter 应由 IME 接管，
    // 不要触发列表导航或执行命令。Escape 仍然允许关闭浮层。
    if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (ranked.length === 0) return;
      setSelectedIndex((i) => Math.min(i + 1, ranked.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Home") {
      e.preventDefault();
      if (ranked.length > 0) setSelectedIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      if (ranked.length > 0) setSelectedIndex(ranked.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      execute(ranked[selectedIndex]);
    }
  }

  const sections = new Map<string, Array<{ cmd: Command; globalIdx: number }>>();
  for (const [globalIdx, cmd] of ranked.entries()) {
    const list = sections.get(cmd.section) ?? [];
    list.push({ cmd, globalIdx });
    sections.set(cmd.section, list);
  }

  return (
    <PaletteShell
      ariaLabel={t("palette.placeholder")}
      onClose={onClose}
      onKeyDown={handleKeyDown}
    >
      <PaletteHeader>
        <SearchIcon size={14} />
        <PaletteInput
          inputRef={inputRef}
          composingRef={composingRef}
          value={query}
          onChange={setQuery}
          ariaLabel={t("palette.placeholder")}
          ariaControls="palette-listbox"
          ariaActiveDescendant={ranked.length > 0 ? `palette-option-${selectedIndex}` : undefined}
          placeholder={t("palette.placeholder")}
        />
      </PaletteHeader>

      <PaletteList
        id="palette-listbox"
        ariaLabel={t("palette.placeholder")}
        listRef={listRef}
        hasItems={ranked.length > 0}
        className="no-scrollbar scroll-fade-y"
      >
        <span
            aria-live="polite"
            aria-atomic="true"
            className="command-palette-span"
          >
            {ranked.length === 0 ? t("palette.empty") : t("palette.result_count", { count: ranked.length })}
          </span>
          {ranked.length === 0 && (
            <PaletteEmpty>{t("palette.empty")}</PaletteEmpty>
          )}
          {[...sections.entries()].map(([section, cmds], sectionIdx) => (
            <div key={section}>
              {sectionIdx > 0 && <div className="command-palette-div" />}
              <div style={{ padding: "6px 20px 4px", fontSize: "var(--fs-meta)", color: "var(--c-text-4)", fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: "0.05em" }}>
                {section}
              </div>
              {cmds.map(({ cmd, globalIdx }) => {
                const isSelected = globalIdx === selectedIndex;
                return (
                  <div
                    key={cmd.id}
                    role="option"
                    id={`palette-option-${globalIdx}`}
                    aria-selected={isSelected}
                    data-cmd-index={globalIdx}
                    onClick={() => execute(cmd)}
                    onMouseEnter={() => setSelectedIndex(globalIdx)}
                    style={{
                      position: "relative",
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "7px 14px",
                      cursor: "pointer",
                      background: isSelected ? "var(--c-accent-bg-light)" : "transparent",
                      borderRadius: "var(--r-btn)",
                      margin: "0 6px",
                      transition: "background var(--dur-fast) var(--ease-out)",
                    }}
                  >
                    {cmd.icon && (
                      <span style={{ color: isSelected ? "var(--c-accent)" : "var(--c-text-5)", flexShrink: 0, display: "flex", transition: "color var(--dur-fast) var(--ease-out)" }}>
                        {cmd.icon}
                      </span>
                    )}
                    <div className="command-palette-div-2">
                      <div className="command-palette-div-3">
                        {cmd.label}
                      </div>
                      {cmd.subtitle && (
                        <div className="command-palette-div-4">
                          {cmd.subtitle}
                        </div>
                      )}
                    </div>
                    {cmd.shortcut && (
                      <span className="ui-kbd command-palette-span-2" >
                        {cmd.shortcut}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
      </PaletteList>
      <PaletteFooter hints={footerHints} />
    </PaletteShell>
  );
}
