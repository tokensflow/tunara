import { useSyncExternalStore } from "react";

export interface TerminalGridSize {
  cols: number;
  rows: number;
}

const sizes = new Map<string, TerminalGridSize>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Published by each terminal pane whenever xterm's grid changes. */
function publishTerminalGridSize(sessionId: string, size: TerminalGridSize | null): void {
  const current = sizes.get(sessionId);
  if (size && current?.cols === size.cols && current.rows === size.rows) return;
  if (size) sizes.set(sessionId, size);
  else if (!sizes.delete(sessionId)) return;
  emit();
}

/** Publishes the pane's grid now and on every resize; the returned cleanup withdraws it. */
export function registerTerminalGridSize(
  term: { cols: number; rows: number; onResize: (listener: (size: TerminalGridSize) => void) => { dispose(): void } },
  sessionId: () => string,
): () => void {
  publishTerminalGridSize(sessionId(), { cols: term.cols, rows: term.rows });
  const disposable = term.onResize(({ cols, rows }) => publishTerminalGridSize(sessionId(), { cols, rows }));
  return () => {
    disposable.dispose();
    publishTerminalGridSize(sessionId(), null);
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTerminalGridSize(sessionId: string | undefined): TerminalGridSize | undefined {
  return useSyncExternalStore(subscribe, () => (sessionId ? sizes.get(sessionId) : undefined));
}
