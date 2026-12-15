import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import "./global-terminal-search.css";
import { deriveTitle, type Session } from "../types";
import { autoTitleCollides } from "@/modules/session/default-title";
import { useUIStore } from "@/state/ui";
import { useSessionsStore } from "@/state/sessions";
import { Icon, SearchIcon, Terminal, TerminalWindow } from "@/ui/icons";
import { useT } from "@/modules/i18n";
import {
  PaletteEmpty,
  PaletteFooter,
  PaletteHeader,
  PaletteInput,
  PaletteList,
  PaletteShell,
  usePaletteFooterHints,
} from "./PaletteShell";
import { listTerminalSearchSources, revealTerminalSearchMatch } from "@/modules/terminal/lib/terminal-action-registry";
import {
  buildTerminalSearchSnippet,
  compileTerminalSearch,
  createLatestSearchRunner,
  groupTerminalSearchMatches,
  searchTerminalSources,
  TERMINAL_SEARCH_MAX_RESULTS,
  type TerminalSearchGroup,
  type TerminalSearchResultItem,
  type TerminalSearchSource,
} from "@/modules/terminal/lib/cross-session-search";

// Transient per-run memory so reopening restores the last lookup. Never persisted.
const lastGlobalSearch = { query: "", regex: false, caseSensitive: false };

const SEARCH_DEBOUNCE_MS = 60;

interface SearchState {
  groups: TerminalSearchGroup[];
  total: number;
  truncated: boolean;
  done: boolean;
  error: "invalid-regex" | null;
}

const IDLE_STATE: SearchState = { groups: [], total: 0, truncated: false, done: true, error: null };

function yieldToHost(): Promise<void> {
  if (typeof MessageChannel === "undefined") return new Promise((resolve) => setTimeout(resolve, 0));
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

function orderSources(sources: TerminalSearchSource[], sessions: readonly Session[], activeSessionId: string | null): TerminalSearchSource[] {
  const rank = new Map(sessions.map((session, index) => [session.id, session.id === activeSessionId ? -1 : index]));
  return sources
    .filter((source) => rank.has(source.sessionId))
    .sort((a, b) => (rank.get(a.sessionId) ?? 0) - (rank.get(b.sessionId) ?? 0));
}

export function GlobalTerminalSearch({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [query, setQuery] = useState(lastGlobalSearch.query);
  const [regex, setRegex] = useState(lastGlobalSearch.regex);
  const [caseSensitive, setCaseSensitive] = useState(lastGlobalSearch.caseSensitive);
  const [state, setState] = useState<SearchState>(IDLE_STATE);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const runnerRef = useRef(createLatestSearchRunner());
  const footerHints = usePaletteFooterHints();

  const sessions = useSessionsStore((s) => s.sessions);
  const sessionsById = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions]);

  useEffect(() => {
    lastGlobalSearch.query = query;
    lastGlobalSearch.regex = regex;
    lastGlobalSearch.caseSensitive = caseSensitive;
    const runner = runnerRef.current;
    const run = runner.begin();
    const compiled = compileTerminalSearch(query, { regex, caseSensitive });
    if (!compiled.ok) {
      setState(compiled.reason === "invalid-regex" ? { ...IDLE_STATE, error: "invalid-regex" } : IDLE_STATE);
      return () => runner.cancel();
    }
    setState((previous) => ({ ...previous, done: false, error: null }));
    const timer = setTimeout(() => {
      if (run.isCancelled()) return;
      const { sessions: currentSessions, activeSessionId: currentActive } = useSessionsStore.getState();
      const sources = orderSources(listTerminalSearchSources(), currentSessions, currentActive);
      void searchTerminalSources(sources, compiled.find, {
        isCancelled: run.isCancelled,
        yieldToHost,
        onProgress: (snapshot) => {
          if (run.isCancelled()) return;
          setState({
            groups: groupTerminalSearchMatches(snapshot.matches, sources),
            total: snapshot.matches.length,
            truncated: snapshot.truncated,
            done: snapshot.done,
            error: null,
          });
        },
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      runner.cancel();
    };
  }, [query, regex, caseSensitive]);

  const flat = useMemo(() => state.groups.flatMap((group) => group.matches), [state.groups]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, regex, caseSensitive]);

  useEffect(() => {
    setSelectedIndex((index) => (flat.length === 0 ? 0 : Math.min(index, flat.length - 1)));
  }, [flat.length]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const selected = listRef.current?.querySelector<HTMLElement>(`[data-result-index="${selectedIndex}"]`);
    selected?.scrollIntoView?.({ block: "nearest" });
  }, [selectedIndex]);

  const choose = (item: TerminalSearchResultItem | undefined) => {
    if (!item) return;
    onClose();
    revealTerminalSearchMatch(item.sessionId, item.row, item.start, item.end);
  };

  function handleKeyDown(e: React.KeyboardEvent) {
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
      if (flat.length > 0) setSelectedIndex((i) => Math.min(i + 1, flat.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(flat[selectedIndex]);
    }
  }

  const sessionLabel = (sessionId: string) => {
    const session = sessionsById.get(sessionId);
    if (!session) return { title: sessionId, detail: "" };
    const loginShell = useUIStore.getState().loginShell;
    const { primary } = deriveTitle(session, { loginShell, numbered: autoTitleCollides(session, sessions, { loginShell }) });
    const detail = session.remote ? `${session.remote.user}@${session.remote.host}` : session.dir;
    return { title: primary, detail };
  };

  const statusText = state.error === "invalid-regex"
    ? t("terminal_search.invalid_regex")
    : !query
      ? t("terminal_search.hint")
      : !state.done && state.total === 0
        ? t("terminal_search.searching")
        : state.total === 0
          ? t("terminal_search.no_results")
          : state.truncated
            ? t("terminal_search.summary_capped", { count: state.total, sessions: state.groups.length, max: TERMINAL_SEARCH_MAX_RESULTS })
            : t("terminal_search.summary", { count: state.total, sessions: state.groups.length });

  // Empty result sets get the shared PaletteEmpty row (same as CommandPalette)
  // instead of the compact status line used for hint/searching/summary text.
  const showPaletteEmpty = Boolean(query) && !state.error && state.done && state.total === 0;

  let flatIndex = 0;

  return (
    <PaletteShell
      ariaLabel={t("terminal_search.title")}
      onClose={onClose}
      onKeyDown={handleKeyDown}
      wide
      maxHeight="70vh"
    >
      <PaletteHeader>
        <SearchIcon size={14} color={state.error ? "var(--c-error)" : undefined} />
        <PaletteInput
          inputRef={inputRef}
          composingRef={composingRef}
          value={query}
          onChange={setQuery}
          ariaLabel={t("terminal_search.placeholder")}
          ariaControls="terminal-search-listbox"
          ariaActiveDescendant={flat.length > 0 ? `terminal-search-option-${selectedIndex}` : undefined}
          ariaInvalid={Boolean(state.error)}
          placeholder={t("terminal_search.placeholder")}
          spellCheck={false}
        />
          <button
            type="button"
            className="hover-bg terminal-search-toggle"
            aria-pressed={regex}
            title={t("term.search.regex")}
            aria-label={t("term.search.regex")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { setRegex((value) => !value); inputRef.current?.focus(); }}
          >
            .*
          </button>
          <button
            type="button"
            className="hover-bg terminal-search-toggle"
            aria-pressed={caseSensitive}
            title={t("term.search.case_sensitive")}
            aria-label={t("term.search.case_sensitive")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { setCaseSensitive((value) => !value); inputRef.current?.focus(); }}
          >
            Aa
          </button>
      </PaletteHeader>
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="terminal-search-status"
          data-empty={showPaletteEmpty}
          data-error={Boolean(state.error)}
          data-results={flat.length > 0}
        >
          {showPaletteEmpty ? <PaletteEmpty>{statusText}</PaletteEmpty> : statusText}
        </div>
        <PaletteList
          id="terminal-search-listbox"
          ariaLabel={t("terminal_search.title")}
          listRef={listRef}
          hasItems={flat.length > 0}
          className="no-scrollbar scroll-fade-y"
        >
          {state.groups.map((group) => {
            const label = sessionLabel(group.sessionId);
            const remote = Boolean(sessionsById.get(group.sessionId)?.remote);
            return (
              <div key={group.sessionId} role="group" aria-label={label.title}>
                <div className="terminal-search-group">
                  <Icon icon={remote ? TerminalWindow : Terminal} size={12} />
                  <span>{label.title}</span>
                  {label.detail && (
                    <span className="terminal-search-session-detail">
                      {label.detail}
                    </span>
                  )}
                  <span className="terminal-search-count">{group.matches.length}</span>
                </div>
                {group.matches.map((item) => {
                  const index = flatIndex++;
                  const selected = index === selectedIndex;
                  const snippet = buildTerminalSearchSnippet(item.text, item);
                  return (
                    <div
                      key={`${item.sessionId}:${item.row}`}
                      role="option"
                      id={`terminal-search-option-${index}`}
                      aria-selected={selected}
                      data-result-index={index}
                      onClick={() => choose(item)}
                      onMouseEnter={() => setSelectedIndex(index)}
                      className="terminal-search-option"
                    >
                      <div className="terminal-search-row">
                        <span className="terminal-search-line">
                          {t("terminal_search.line", { line: item.row + 1 })}
                        </span>
                        <span className="terminal-search-snippet">
                          {snippet.before}
                          <mark>{snippet.match}</mark>
                          {snippet.after}
                        </span>
                      </div>
                      {item.command && (
                        <div className="terminal-search-command">
                          {t("terminal_search.block", { command: item.command })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </PaletteList>
        <PaletteFooter hints={footerHints} />
    </PaletteShell>
  );
}
