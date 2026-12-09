import { act, renderHook } from "@testing-library/react";
import type { SearchAddon } from "@xterm/addon-search";
import type { Terminal } from "@xterm/xterm";
import { expect, test, vi } from "vitest";
import {
  registerTerminalBinding,
  setLogicalActiveTerminalPane,
} from "@/modules/terminal/lib/binding-aware-async-action";
import { nextSearchBarPlacement, useTerminalSearch } from "@/ui/useTerminalSearch";

function mountSearch(id: string, ptyId: number) {
  registerTerminalBinding({
    logicalSessionId: id,
    paneId: id,
    physicalPtyId: ptyId,
    transportGeneration: id,
    terminalInstanceEpoch: ptyId,
  }, vi.fn());
  const { result } = renderHook(() => useTerminalSearch(id));
  const addon = {
    findNext: vi.fn(),
    findPrevious: vi.fn(),
    clearDecorations: vi.fn(),
    onDidChangeResults: () => ({ dispose() {} }),
  };
  const terminal = { clearSelection: vi.fn() };
  act(() => { result.current.registerSearchAddon(addon as unknown as SearchAddon, terminal as unknown as Terminal); });
  return { search: result, addon, terminal };
}

test("reopening Find uses the last query and options for both the bar and the search", () => {
  const a = mountSearch("a", 1);
  const b = mountSearch("b", 2);

  setLogicalActiveTerminalPane("a");
  act(() => a.search.current.openSearch());
  act(() => a.search.current.handleSearchChange("alpha"));
  act(() => a.search.current.closeSearch());

  setLogicalActiveTerminalPane("b");
  act(() => b.search.current.openSearch());
  act(() => b.search.current.handleSearchChange("beta"));
  act(() => b.search.current.toggleRegex());
  act(() => b.search.current.toggleCaseSensitive());
  act(() => b.search.current.closeSearch());

  setLogicalActiveTerminalPane("a");
  a.addon.findNext.mockClear();
  act(() => a.search.current.openSearch());

  const options = expect.objectContaining({ regex: true, caseSensitive: true });
  expect(a.addon.findNext.mock.lastCall?.[0]).toBe("beta");
  expect(a.search.current).toMatchObject({
    searchQuery: "beta", useRegex: true, caseSensitive: true,
  });
  expect(a.addon.findNext).toHaveBeenCalledExactlyOnceWith("beta", options);

  act(() => a.search.current.handleSearchNext());
  act(() => a.search.current.handleSearchPrev());
  expect(a.addon.findNext).toHaveBeenLastCalledWith("beta", options);
  expect(a.addon.findPrevious).toHaveBeenCalledExactlyOnceWith("beta", options);

  act(() => a.search.current.closeSearch());
  setLogicalActiveTerminalPane("b");
  act(() => b.search.current.openSearch());
  act(() => b.search.current.handleSearchChange(""));
  act(() => b.search.current.closeSearch());

  setLogicalActiveTerminalPane("a");
  a.addon.findNext.mockClear();
  a.addon.clearDecorations.mockClear();
  act(() => a.search.current.openSearch());
  expect(a.search.current.searchQuery).toBe("");
  expect(a.search.current.searchCount).toBeNull();
  expect(a.addon.findNext).not.toHaveBeenCalled();
  expect(a.addon.clearDecorations).toHaveBeenCalledOnce();
});

test("closing Find clears the selected match, not only the decorations", () => {
  const a = mountSearch("close-a", 7);
  setLogicalActiveTerminalPane("close-a");
  act(() => a.search.current.openSearch());
  act(() => a.search.current.handleSearchChange("status"));
  a.addon.clearDecorations.mockClear();
  act(() => a.search.current.closeSearch());
  expect(a.addon.clearDecorations).toHaveBeenCalledOnce();
  expect(a.terminal.clearSelection).toHaveBeenCalledOnce();
});

test("the search bar moves aside only when it covers the active match", () => {
  // Real DOMRects: their edges are getters, so a spread copy would lose them.
  const parent = new DOMRect(0, 0, 800, 600);
  const topBar = new DOMRect(500, 8, 288, 36);
  const bottomBar = new DOMRect(500, 556, 288, 36);
  const cell = (left: number, top: number) => [{ left, top, right: left + 40, bottom: top + 18 }];

  // Row 1, right end: under the bar, so it moves to the bottom slot.
  expect(nextSearchBarPlacement("top", cell(700, 0), topBar, parent)).toBe("bottom");
  // Row 1, left of the bar, or row 3 below it: no reason to move.
  expect(nextSearchBarPlacement("top", cell(100, 0), topBar, parent)).toBe("top");
  expect(nextSearchBarPlacement("top", cell(700, 54), topBar, parent)).toBe("top");
  // At the bottom, the next match in the middle does not bounce it back.
  expect(nextSearchBarPlacement("bottom", cell(700, 300), bottomBar, parent)).toBe("bottom");
  // A match under the bottom slot sends it back to the top.
  expect(nextSearchBarPlacement("bottom", cell(700, 570), bottomBar, parent)).toBe("top");
  // When both slots would cover it (a two-row pane), it stays put.
  const short = new DOMRect(0, 0, 800, 50);
  const shortBottom = new DOMRect(500, 6, 288, 36);
  expect(nextSearchBarPlacement("bottom", cell(700, 18), shortBottom, short)).toBe("bottom");
  // No visible match (scrolled away): stay.
  expect(nextSearchBarPlacement("top", [], topBar, parent)).toBe("top");
});
