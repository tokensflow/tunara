import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { SearchAddon } from "@xterm/addon-search";
import type { Terminal } from "@xterm/xterm";
import { getSearchDecorations } from "@/styles/terminalTheme";
import { useUIStore } from "@/state/ui";
import { bindingAwareAsyncAction, issueFocusReturnToken } from "@/modules/terminal/lib/binding-aware-async-action";

// Remember the last terminal search query + options for this run so reopening
// the search bar (in any terminal) restores the previous lookup instead of an
// empty box. Module-level on purpose: transient, shared across terminals, and
// not worth persisting to disk.
let lastTerminalSearch = { query: "", useRegex: false, caseSensitive: false };
type TerminalSearch = typeof lastTerminalSearch;

// Resolve decorations lazily so searches follow the current terminal theme.
function getSearchOptions({ useRegex, caseSensitive }: TerminalSearch) {
  const { theme } = useUIStore.getState();
  return {
    regex: useRegex,
    caseSensitive,
    wholeWord: false,
    decorations: getSearchDecorations(theme),
  };
}

export type SearchBarPlacement = "top" | "bottom";
type Rect = { left: number; top: number; right: number; bottom: number };
type SearchTerminal = Pick<Terminal, "clearSelection" | "getSelectionPosition" | "buffer" | "cols" | "rows" | "element">;

// The bar floats over the top-right of the terminal. When the active match
// sits under it, move the bar to the mirrored bottom slot (same inset), but
// only if the match is visible there; otherwise stay put to avoid jumping.
export function nextSearchBarPlacement(current: SearchBarPlacement, match: Rect[], bar: Rect, parent: Rect): SearchBarPlacement {
  const height = bar.bottom - bar.top;
  const inset = current === "top" ? bar.top - parent.top : parent.bottom - bar.bottom;
  const slot = (placement: SearchBarPlacement): Rect => placement === "top"
    ? { left: bar.left, right: bar.right, top: parent.top + inset, bottom: parent.top + inset + height }
    : { left: bar.left, right: bar.right, top: parent.bottom - inset - height, bottom: parent.bottom - inset };
  const covers = (r: Rect) => match.some((m) => m.left < r.right && m.right > r.left && m.top < r.bottom && m.bottom > r.top);
  const other = current === "top" ? "bottom" : "top";
  return covers(slot(current)) && !covers(slot(other)) ? other : current;
}

// Screen rects of the active match; findNext/findPrevious select it.
function activeMatchRects(term: SearchTerminal): Rect[] {
  const range = term.getSelectionPosition();
  const screen = term.element?.querySelector(".xterm-screen")?.getBoundingClientRect();
  if (!range || !screen || !term.cols || !term.rows) return [];
  const cellWidth = screen.width / term.cols;
  const cellHeight = screen.height / term.rows;
  const viewportY = term.buffer.active.viewportY;
  const rects: Rect[] = [];
  for (let y = range.start.y; y <= range.end.y; y++) {
    const row = y - viewportY;
    if (row < 0 || row >= term.rows) continue;
    const startX = y === range.start.y ? range.start.x : 0;
    const endX = y === range.end.y ? range.end.x : term.cols;
    rects.push({
      left: screen.left + startX * cellWidth,
      right: screen.left + endX * cellWidth,
      top: screen.top + row * cellHeight,
      bottom: screen.top + (row + 1) * cellHeight,
    });
  }
  return rects;
}

export function useTerminalSearch(sessionId: string) {
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const searchTerminalRef = useRef<SearchTerminal | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchBarRef = useRef<HTMLDivElement>(null);
  const searchOpenRef = useRef(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState(lastTerminalSearch);
  const [searchCount, setSearchCount] = useState<{ current: number; total: number } | null>(null);
  const [searchBarPlacement, setSearchBarPlacement] = useState<SearchBarPlacement>("top");

  const runSearch = useCallback((next: TerminalSearch) => {
    if (next.query) {
      searchAddonRef.current?.findNext(next.query, getSearchOptions(next));
    } else {
      searchAddonRef.current?.clearDecorations();
      setSearchCount(null);
    }
  }, []);

  const registerSearchAddon = useCallback((searchAddon: SearchAddon, terminal?: SearchTerminal) => {
    searchAddonRef.current = searchAddon;
    searchTerminalRef.current = terminal ?? null;
    return searchAddon.onDidChangeResults((e) => {
      if (e.resultCount === 0) setSearchCount({ current: 0, total: 0 });
      else setSearchCount({ current: e.resultIndex + 1, total: e.resultCount });
    });
  }, []);

  // Runs after each result renders, so the bar is mounted (also when Find
  // reopens with the last query) and its rect is where it really is now.
  useLayoutEffect(() => {
    const bar = searchBarRef.current;
    const parent = bar?.offsetParent;
    const terminal = searchTerminalRef.current;
    if (!searchCount?.total || !bar || !parent || !terminal) return;
    const current = bar.dataset.placement === "bottom" ? "bottom" : "top";
    setSearchBarPlacement(nextSearchBarPlacement(current, activeMatchRects(terminal), bar.getBoundingClientRect(), parent.getBoundingClientRect()));
  }, [searchCount]);

  const closeSearch = useCallback(() => {
    const token = issueFocusReturnToken(sessionId);
    searchOpenRef.current = false;
    setSearchOpen(false);
    setSearchCount(null);
    searchAddonRef.current?.clearDecorations();
    // findNext selects the active match; a leftover selection reads as a stale highlight.
    searchTerminalRef.current?.clearSelection();
    if (token) bindingAwareAsyncAction(token).focus();
  }, [sessionId]);

  const openSearch = useCallback(() => {
    const token = issueFocusReturnToken(sessionId);
    if (!token) return;
    const action = bindingAwareAsyncAction(token);
    if (!action.isCurrent()) return;
    searchOpenRef.current = true;
    setSearchOpen(true);
    setSearchBarPlacement("top");
    const restored = lastTerminalSearch;
    setSearch(restored);
    runSearch(restored);
    requestAnimationFrame(() => {
      if (!action.isCurrent()) return;
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, [runSearch, sessionId]);

  const handleCustomKeyEvent = useCallback((e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLocaleLowerCase() === "f" && e.type === "keydown") {
      openSearch();
      return false;
    }
    if (e.key === "Escape" && e.type === "keydown" && searchOpenRef.current) {
      closeSearch();
      return false;
    }
    return true;
  }, [closeSearch, openSearch]);

  const updateSearch = useCallback((next: TerminalSearch) => {
    lastTerminalSearch = next;
    setSearch(next);
    runSearch(next);
  }, [runSearch]);

  const handleSearchChange = useCallback((value: string) => {
    updateSearch({ ...search, query: value });
  }, [search, updateSearch]);

  const handleSearchNext = useCallback(() => {
    searchAddonRef.current?.findNext(search.query, getSearchOptions(search));
  }, [search]);

  const handleSearchPrev = useCallback(() => {
    searchAddonRef.current?.findPrevious(search.query, getSearchOptions(search));
  }, [search]);

  const toggleRegex = useCallback(() => {
    updateSearch({ ...search, useRegex: !search.useRegex });
  }, [search, updateSearch]);

  const toggleCaseSensitive = useCallback(() => {
    updateSearch({ ...search, caseSensitive: !search.caseSensitive });
  }, [search, updateSearch]);

  return {
    searchInputRef,
    searchBarRef,
    searchBarPlacement,
    searchOpen,
    searchQuery: search.query,
    searchCount,
    useRegex: search.useRegex,
    caseSensitive: search.caseSensitive,
    registerSearchAddon,
    handleCustomKeyEvent,
    handleSearchChange,
    handleSearchNext,
    handleSearchPrev,
    toggleRegex,
    toggleCaseSensitive,
    openSearch,
    closeSearch,
  };
}
