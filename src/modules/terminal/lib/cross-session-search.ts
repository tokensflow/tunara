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

export type TerminalSearchMatcher = (line: string, folded?: string | null) => TerminalSearchSpan | null;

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
const CACHE_BLOCK_SIZE = 64;
const NON_ASCII = /[\u0080-\uffff]/;
const matcherKeys = new WeakMap<TerminalSearchMatcher, string>();

function compiledMatcher(key: string, find: TerminalSearchMatcher): CompiledTerminalSearch {
  matcherKeys.set(find, key);
  return { ok: true, find };
}

export function compileTerminalSearch(query: string, options: TerminalSearchOptions): CompiledTerminalSearch {
  if (!query) return { ok: false, reason: "empty" };
  if (options.regex) {
    let pattern: RegExp;
    try {
      pattern = new RegExp(query, options.caseSensitive ? "g" : "gi");
    } catch {
      return { ok: false, reason: "invalid-regex" };
    }
    return compiledMatcher((options.caseSensitive ? "R" : "r") + query, (line) => {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(line)) !== null) {
        if (match[0].length > 0) return { start: match.index, end: match.index + match[0].length };
        // Zero-width matches (`^`, lookarounds) never identify a location.
        pattern.lastIndex = match.index + 1;
        if (pattern.lastIndex > line.length) break;
      }
      return null;
    });
  }
  if (options.caseSensitive) {
    return compiledMatcher("s" + query, (line) => {
      const index = line.indexOf(query);
      return index < 0 ? null : { start: index, end: index + query.length };
    });
  }
  const needle = query.toLowerCase();
  const ascii = NON_ASCII.test(needle) ? null : new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  return compiledMatcher("i" + needle, (line, folded) => {
    if (folded === null || (folded === undefined && !NON_ASCII.test(line))) {
      if (!ascii) return null;
      ascii.lastIndex = 0;
      return ascii.test(line) ? { start: ascii.lastIndex - needle.length, end: ascii.lastIndex } : null;
    }
    const lowered = folded ?? line.toLowerCase();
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
  });
}

interface SearchBlockHit extends TerminalSearchSpan {
  index: number;
}

class CachedSearchBlock {
  readonly lines: string[];
  private readonly folded: (string | null)[];
  private key = "";
  private hits: SearchBlockHit[] = [];

  constructor(row: number, readLine: TerminalSearchSource["readLine"]) {
    this.lines = Array.from({ length: CACHE_BLOCK_SIZE }, (_, i) => readLine(row - i) ?? "");
    this.folded = this.lines.map((line) => NON_ASCII.test(line) ? line.toLowerCase() : null);
  }

  match(key: string, find: TerminalSearchMatcher, isCapped: (hits: number) => boolean): readonly SearchBlockHit[] {
    if (key === this.key) return this.hits;
    const hits: SearchBlockHit[] = [];
    const check = (index: number) => {
      const line = this.lines[index];
      const span = line && find(line, this.folded[index]);
      return span ? isCapped(hits.push({ index, ...span })) : false;
    };
    // Extending a literal may move the first match on its row, but cannot
    // introduce hits on previously unmatched rows.
    if (this.key && (key[0] === "s" || key[0] === "i") && key.startsWith(this.key)) {
      for (const { index } of this.hits) if (check(index)) return hits;
    } else {
      for (let index = 0; index < CACHE_BLOCK_SIZE; index += 1) if (check(index)) return hits;
    }
    this.key = key;
    this.hits = hits;
    return hits;
  }
}

export class TerminalSearchCache {
  private readonly blocks = new Map<number, CachedSearchBlock>();
  private readonly terminal: Terminal;
  private readonly subscriptions;
  private anchor: IMarker | undefined;
  private anchorId = 0;
  private offset = 0;
  private stableEnd = 0;

  constructor(terminal: Terminal) {
    this.terminal = terminal;
    this.subscriptions = [
      terminal.onResize(() => this.reset()),
      terminal.buffer.onBufferChange((buffer) => {
        if (buffer.type === "normal") this.reset();
      }),
    ];
  }

  private reset(): void {
    this.blocks.clear();
    this.anchor?.dispose();
    this.anchor = undefined;
    this.offset = 0;
  }

  dispose(): void {
    this.reset();
    this.stableEnd = 0;
    for (const subscription of this.subscriptions.splice(0)) subscription.dispose();
  }

  sync(): void {
    if (!this.subscriptions.length) return;
    const buffer = this.terminal.buffer.normal;
    this.stableEnd = buffer.baseY;
    if (this.anchor?.isDisposed) this.reset();
    if (this.anchor) {
      const offset = this.anchorId - this.anchor.line;
      if (offset !== this.offset) {
        this.offset = offset;
        for (const end of this.blocks.keys()) {
          if (end - CACHE_BLOCK_SIZE < offset) this.blocks.delete(end);
        }
      }
    }
    // xterm mutates the live screen, not rows above baseY. A marker in
    // scrollback tracks absolute row shifts when the circular buffer trims.
    if (this.stableEnd >= CACHE_BLOCK_SIZE && this.terminal.buffer.active.type === "normal"
      && (!this.anchor || this.anchor.line < this.stableEnd / 2)) {
      this.anchor?.dispose();
      this.anchorId = this.offset + this.stableEnd - 1;
      this.anchor = this.terminal.registerMarker(-1 - buffer.cursorY);
    }
  }

  blockAt(row: number, readLine: TerminalSearchSource["readLine"]): CachedSearchBlock | undefined {
    const end = row + this.offset + 1;
    if (row >= this.stableEnd || row < CACHE_BLOCK_SIZE - 1 || end % CACHE_BLOCK_SIZE !== 0) return;
    let block = this.blocks.get(end);
    if (!block) {
      block = new CachedSearchBlock(row, readLine);
      this.blocks.set(end, block);
    }
    return block;
  }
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
  const key = matcherKeys.get(find);

  for (const source of sources) {
    const cache = key ? source.cache : undefined;
    cache?.sync();
    let sessionCount = 0;
    const isCapped = (hits: number) => matches.length + hits >= maxResults || sessionCount + hits >= maxResultsPerSession;
    const addMatch = (row: number, text: string, { start, end }: TerminalSearchSpan) => {
      matches.push({ sessionId: source.sessionId, row, start, end, text });
      sessionCount += 1;
      const capped = isCapped(0);
      truncated ||= capped;
      return capped;
    };
    rows: for (let row = source.lineCount - 1; row >= 0; row -= 1) {
      if (++sinceCheck >= TIME_CHECK_INTERVAL) {
        sinceCheck = 0;
        if (now() - sliceStart >= sliceBudgetMs) {
          if (onProgress && matches.length !== reportedCount) {
            reportedCount = matches.length;
            onProgress(snapshot(false));
          }
          await yieldToHost();
          if (isCancelled()) return { ...snapshot(false), cancelled: true };
          cache?.sync();
          sliceStart = now();
        }
      }
      const block = cache?.blockAt(row, source.readLine);
      if (block && key) {
        for (const hit of block.match(key, find, isCapped)) {
          if (addMatch(row - hit.index, block.lines[hit.index], hit)) {
            scannedLines += hit.index + 1;
            break rows;
          }
        }
        scannedLines += CACHE_BLOCK_SIZE;
        sinceCheck += CACHE_BLOCK_SIZE - 1;
        row -= CACHE_BLOCK_SIZE - 1;
        continue;
      }
      scannedLines += 1;
      const text = source.readLine(row);
      if (!text) continue;
      const span = find(text);
      if (span && addMatch(row, text, span)) break;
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
  const bySession = new Map<string, TerminalSearchResultItem[]>();
  const blocksBySession = new Map(sources.map((source) => [source.sessionId, source.blocks ?? []]));
  for (const match of matches) {
    const blocks = blocksBySession.get(match.sessionId) ?? [];
    const block = blocks.length > 0 ? findCommandBlockAtRow(blocks as readonly TerminalCommandBlock[], match.row) : null;
    const command = block ? normalizeBlockCommand(block.command) : "";
    const list = bySession.get(match.sessionId) ?? [];
    list.push({ ...match, command: command || null });
    bySession.set(match.sessionId, list);
  }
  const order = sources.map((source) => source.sessionId);
  return [...bySession.entries()]
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([sessionId, items]) => ({ sessionId, matches: items }));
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
  let before = text.slice(fromIndex, start);
  let after = text.slice(end, toIndex);
  before = fromIndex > 0 ? `…${before.trimStart()}` : before.trimStart();
  after = toIndex < text.length ? `${after.trimEnd()}…` : after.trimEnd();
  return { before, match: text.slice(start, end), after };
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
