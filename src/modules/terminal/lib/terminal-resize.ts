import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";

interface ObserveTerminalResizeOptions {
  element: HTMLElement;
  terminal: Terminal;
  fit: FitAddon;
  resizePty: (cols: number, rows: number) => void;
  isDisposed: () => boolean;
  // Rebuild the WebGL texture atlas after fitting. A resize already forces a
  // full redraw, so this only makes the previously implicit atlas rebuild
  // explicit; it is what made "resize fixes the garbled text" work. No-op
  // under the DOM renderer.
  rebuildAtlas?: () => void;
}

export const TERMINAL_PTY_RESIZE_DEBOUNCE_MS = 32;

export function observeTerminalResize({
  element,
  terminal,
  fit,
  resizePty,
  isDisposed,
  rebuildAtlas,
}: ObserveTerminalResizeOptions): () => void {
  let lastW = element.clientWidth;
  let lastH = element.clientHeight;
  let fitTimer: ReturnType<typeof setTimeout> | null = null;
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;

  const observer = new ResizeObserver(() => {
    if (fitTimer) clearTimeout(fitTimer);
    fitTimer = setTimeout(() => {
      fitTimer = null;
      if (isDisposed()) return;
      const w = element.clientWidth;
      const h = element.clientHeight;
      if (w === lastW && h === lastH) return;
      if (w === 0 || h === 0) return;
      lastW = w;
      lastH = h;
      fit.fit();
      rebuildAtlas?.();
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        if (!isDisposed()) resizePty(terminal.cols, terminal.rows);
      }, TERMINAL_PTY_RESIZE_DEBOUNCE_MS);
    }, 8);
  });

  observer.observe(element);

  return () => {
    observer.disconnect();
    if (fitTimer) clearTimeout(fitTimer);
    if (resizeTimer) clearTimeout(resizeTimer);
  };
}

/**
 * Leading inset that centres the cell grid in its container. FitAddon floors
 * the grid and reserves a 14px gutter for xterm's overlay scrollbar, so every
 * leftover pixel used to land on the right and bottom. The fit wrapper below
 * clears the inset before each fit, so the inset never changes cols/rows; the
 * overlay scrollbar simply floats over the right margin while scrolling.
 */
export function centeredTerminalInset(available: number, cells: number, cellSize: number): number {
  return Math.max(0, Math.floor((available - cells * cellSize) / 2));
}

/** Re-centre the grid after FitAddon picked cols/rows; no-op until the renderer has measured a cell. */
function balanceTerminalInset(terminal: Terminal): void {
  const element = terminal.element;
  const parent = element?.parentElement;
  const cell = (terminal as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { width: number; height: number } } } } } })
    ._core?._renderService?.dimensions?.css?.cell;
  if (!element || !parent || !cell?.width || !cell.height) return;
  const style = getComputedStyle(parent);
  element.style.paddingLeft = `${centeredTerminalInset(parseInt(style.width), terminal.cols, cell.width)}px`;
  element.style.paddingTop = `${centeredTerminalInset(parseInt(style.height), terminal.rows, cell.height)}px`;
}

/**
 * Every caller fits through this addon, so centring the grid here covers window
 * resizes, splits, font changes and renderer swaps alike. The previous inset is
 * cleared first so FitAddon measures the full width.
 */
export function centerTerminalGridOnFit(fit: FitAddon, terminal: Terminal): void {
  const fitGrid = fit.fit.bind(fit);
  fit.fit = () => {
    if (terminal.element) terminal.element.style.padding = "";
    fitGrid();
    balanceTerminalInset(terminal);
  };
}
