import type { IMarker, Terminal } from "@xterm/xterm";
import { findCommandBlockAtRow, normalizeBlockCommand, type TerminalCommandBlock } from "./terminal-blocks.ts";

export interface TerminalSearchOptions {
  regex: boolean;
  caseSensitive: boolean;
}

export interface TerminalSearchSpan {
  start: number;
  end: number;
}

export type TerminalSearchMatcher = (line: string) => TerminalSearchSpan | null;

export type CompiledTerminalSearch =
  | { ok: true; find: TerminalSearchMatcher }
  | { ok: false; reason: "empty" | "invalid-regex" };

type SearchBlock = Pick<TerminalCommandBlock, "command" | "startRow" | "endRow" | "startMarker" | "endMarker">;

/** One in-memory terminal buffer. Rows are absolute xterm buffer rows. */
export interface TerminalSearchSource {
  sessionId: string;
  lineCount: number;
  readLine: (row: number) => string | null | undefined;
  cache?: TerminalSearchCache;
  blocks?: readonly SearchBlock[];
}

export interface TerminalSearchMatch {
  sessionId: string;
  row: number;
  start: number;
  end: number;
  text: string;
}

export interface TerminalSearchResultItem extends TerminalSearchMatch {
  command: string | null;
}

export interface TerminalSearchGroup {
  sessionId: string;
  matches: TerminalSearchResultItem[];
}

export interface TerminalSearchSnapshot {
  matches: TerminalSearchMatch[];
  scannedLines: number;
  truncated: boolean;
  done: boolean;
}

export interface TerminalSearchRunOptions {
  maxResults?: number;
  maxResultsPerSession?: number;
  /** Wall-clock budget of one synchronous slice before yielding to the host. */
  sliceBudgetMs?: number;
  now?: () => number;
  yieldToHost?: () => Promise<void>;
  isCancelled?: () => boolean;
  onProgress?: (snapshot: TerminalSearchSnapshot) => void;
}

export interface TerminalSearchOutcome extends TerminalSearchSnapshot {
  cancelled: boolean;
}

export const TERMINAL_SEARCH_MAX_RESULTS = 500;
export const TERMINAL_SEARCH_MAX_RESULTS_PER_SESSION = 200;
export const TERMINAL_SEARCH_SLICE_BUDGET_MS = 8;
const TIME_CHECK_INTERVAL = 256;
const NON_ASCII = /[\u0080-\uffff]/;

export function compileTerminalSearch(query: string, options: TerminalSearchOptions): CompiledTerminalSearch {
  if (!query) return { ok: false, reason: "empty" };
  if (options.regex) {
    let pattern: RegExp;
    try {
      pattern = new RegExp(query, options.caseSensitive ? "g" : "gi");
    } catch {
      return { ok: false, reason: "invalid-regex" };
    }
    return {
      ok: true,
      find(line) {
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(line)) !== null) {
          if (match[0].length) return { start: match.index, end: match.index + match[0].length };
          // Zero-width matches (`^`, lookarounds) never identify a location.
          pattern.lastIndex++;
        }
        return null;
      },
    };
  }
  const { caseSensitive } = options;
  const needle = caseSensitive ? query : query.toLowerCase();
  const ascii = !caseSensitive && !NON_ASCII.test(query);
  const anchor = Math.max(0, needle.search(/[^a-z]/));
  const lower = needle[anchor];
  const upper = lower.toUpperCase();
  const unicodeCandidate = /[ik]/.test(needle);
  return {
    ok: true,
    find(line) {
      // Only dotted I and Kelvin sign can introduce ASCII letters when lowercased.
      if (ascii && (!unicodeCandidate || !NON_ASCII.test(line))) {
        const limit = line.length - needle.length + 1;
        let first = limit;
        for (let letter = lower;; letter = upper) {
          let at = anchor - 1;
          while ((at = line.indexOf(letter, at + 1)) >= 0) {
            const start = at - anchor;
            if (start >= first) break;
            let i = 0;
            for (; i < needle.length; i++) {
              const code = line.charCodeAt(start + i);
              if ((code >= 65 && code <= 90 ? code + 32 : code) !== needle.charCodeAt(i)) break;
            }
            if (i === needle.length) {
              first = start;
              break;
            }
          }
          if (letter === upper) break;
        }
        return first === limit ? null : { start: first, end: first + needle.length };
      }
      const lowered = caseSensitive ? line : line.toLowerCase();
      const index = lowered.indexOf(needle);
      if (index < 0) return null;
      const end = index + needle.length;
      if (lowered.length === line.length) return { start: index, end };
      let sourceOffset = 0;
      let foldedOffset = 0;
      let start = 0;
      for (const char of line) {
        const foldedLength = char.toLowerCase().length;
        const sameLength = foldedLength === char.length;
        if (foldedOffset <= index) {
          start = sourceOffset + (sameLength ? index - foldedOffset : 0);
        }
        if (end <= foldedOffset + foldedLength) {
          return { start, end: sourceOffset + (sameLength ? end - foldedOffset : char.length) };
        }
        sourceOffset += char.length;
        foldedOffset += foldedLength;
      }
      return null;
    },
  };
}

export type TerminalSearchCache = ReturnType<typeof createTerminalSearchCache>;

export function createTerminalSearchCache(terminal: Terminal) {
  const { buffer } = terminal;
  const lines: string[] = [];
  let anchor: IMarker | undefined;
  let anchorRow = 0;
  const reset = () => {
    lines.length = 0;
    anchor?.dispose();
    anchor = undefined;
  };
  const subscriptions = [terminal.onResize(reset), buffer.onBufferChange(reset)];
  return {
    lines,
    dispose() {
      for (const subscription of subscriptions.splice(0)) subscription.dispose();
      reset();
    },
    sync() {
      const { baseY, cursorY } = buffer.normal;
      if (anchor?.isDisposed) reset();
      if (!baseY || !subscriptions.length) return 0;
      // Only the screen at and below baseY is mutable. The marker moves when
      // xterm trims scrollback, so retained rows can keep their cached text.
      if (!anchor) {
        if (buffer.active.type !== "normal") return 0;
        anchor = terminal.registerMarker(-1 - cursorY);
        lines.length = baseY;
      } else {
        const trimmed = anchorRow - anchor.line;
        if (trimmed) lines.splice(0, trimmed);
      }
      anchorRow = anchor.line;
      return baseY;
    },
  };
}

function defaultYield(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Scan terminal buffers newest-row-first, one session after another, yielding
 * to the host between bounded slices so typing and PTY output keep flowing.
 */
export async function searchTerminalSources(
  sources: readonly TerminalSearchSource[],
  find: TerminalSearchMatcher,
  {
    maxResults = TERMINAL_SEARCH_MAX_RESULTS,
    maxResultsPerSession = TERMINAL_SEARCH_MAX_RESULTS_PER_SESSION,
    sliceBudgetMs = TERMINAL_SEARCH_SLICE_BUDGET_MS,
    now = () => performance.now(),
    yieldToHost = defaultYield,
    isCancelled = () => false,
    onProgress,
  }: TerminalSearchRunOptions = {},
): Promise<TerminalSearchOutcome> {
  const matches: TerminalSearchMatch[] = [];
  let scannedLines = 0;
  let truncated = false;
  let sliceStart = now();
  let sinceCheck = 0;
  let reportedCount = -1;

  const snapshot = (done: boolean): TerminalSearchSnapshot => ({ matches: matches.slice(), scannedLines, truncated, done });

  for (const source of sources) {
    const { cache, readLine, sessionId } = source;
    const lines = cache?.lines;
    let stableRows = cache?.sync() ?? 0;
    let sessionCount = 0;
    for (let row = source.lineCount - 1; row >= 0; row -= 1) {
      if (++sinceCheck >= TIME_CHECK_INTERVAL) {
        sinceCheck = 0;
        if (now() - sliceStart >= sliceBudgetMs) {
          if (onProgress && matches.length !== reportedCount) {
            reportedCount = matches.length;
            onProgress(snapshot(false));
          }
          await yieldToHost();
          if (isCancelled()) return { ...snapshot(false), cancelled: true };
          stableRows = cache?.sync() ?? 0;
          sliceStart = now();
        }
      }
      scannedLines += 1;
      const text = lines && row < stableRows ? (lines[row] ??= readLine(row) ?? "") : readLine(row);
      if (!text) continue;
      const span = find(text);
      if (!span) continue;
      matches.push({ sessionId, row, ...span, text });
      if (++sessionCount >= maxResultsPerSession || matches.length >= maxResults) {
        truncated = true;
        break;
      }
    }
    if (matches.length >= maxResults) break;
  }
  if (isCancelled()) return { ...snapshot(false), cancelled: true };
  const final = snapshot(true);
  onProgress?.(final);
  return { ...final, cancelled: false };
}

/** Group matches by session in source order and attach the owning command block. */
export function groupTerminalSearchMatches(
  matches: readonly TerminalSearchMatch[],
  sources: readonly Pick<TerminalSearchSource, "sessionId" | "blocks">[],
): TerminalSearchGroup[] {
  const bySession = new Map<string, TerminalSearchGroup>();
  const blocksBySession = new Map(sources.map((source) => [source.sessionId, source.blocks]));
  for (const match of matches) {
    const { sessionId, row } = match;
    const blocks = blocksBySession.get(sessionId);
    const block = blocks && findCommandBlockAtRow(blocks as readonly TerminalCommandBlock[], row);
    const group = bySession.get(sessionId) ?? { sessionId, matches: [] };
    group.matches.push({ ...match, command: (block && normalizeBlockCommand(block.command)) || null });
    bySession.set(sessionId, group);
  }
  const order = sources.map((source) => source.sessionId);
  return [...bySession.values()].sort((a, b) => order.indexOf(a.sessionId) - order.indexOf(b.sessionId));
}

export interface TerminalSearchSnippet {
  before: string;
  match: string;
  after: string;
}

/** Trim a long terminal row to a readable window around the match. */
export function buildTerminalSearchSnippet(text: string, span: TerminalSearchSpan, radius = 48): TerminalSearchSnippet {
  const start = Math.max(0, Math.min(span.start, text.length));
  const end = Math.max(start, Math.min(span.end, text.length));
  const fromIndex = Math.max(0, start - radius);
  const toIndex = Math.min(text.length, end + radius);
  return {
    before: (fromIndex > 0 ? "…" : "") + text.slice(fromIndex, start).trimStart(),
    match: text.slice(start, end),
    after: text.slice(end, toIndex).trimEnd() + (toIndex < text.length ? "…" : ""),
  };
}

export interface TerminalSearchCell {
  chars: string;
  width: number;
}

/**
 * Map a string offset from `translateToString(true)` back to a buffer cell
 * column. Wide glyphs occupy two cells, their trailing cell reports width 0,
 * and empty cells translate to a single space.
 */
export function stringOffsetToCellColumn(
  cellCount: number,
  getCell: (column: number) => TerminalSearchCell | null | undefined,
  offset: number,
): number {
  let consumed = 0;
  for (let column = 0; column < cellCount; column += 1) {
    const cell = getCell(column);
    if (!cell) return column;
    if (cell.width === 0) continue;
    const length = cell.chars.length || 1;
    if (consumed + length > offset) return column;
    consumed += length;
  }
  return cellCount;
}

/** Latest-wins scheduler: starting a new run cancels every earlier one. */
export function createLatestSearchRunner() {
  let generation = 0;
  return {
    begin(): { isCancelled: () => boolean } {
      const current = ++generation;
      return { isCancelled: () => current !== generation };
    },
    cancel() {
      generation += 1;
    },
  };
}
