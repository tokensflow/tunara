import { isMac } from "@/ui/lib/platform";

/** Reading glass (terminal, source, inspector) never drops below this opacity, so text keeps its contrast. */
export const READING_OPACITY_FLOOR = 0.82;

/** The window alpha actually applied: macOS only, and opaque whenever the system asks for less transparency. */
export function effectiveWindowOpacity(s: { backgroundOpacity: number; reduceTransparency: boolean }): number {
  return isMac && !s.reduceTransparency ? s.backgroundOpacity : 1;
}

/** Reading glass loses a third of the shell's transparency, so it always stays denser than the shell around it. */
export function readingOpacity(windowOpacity: number): number {
  if (windowOpacity >= 1) return 1;
  return Math.round(Math.max(READING_OPACITY_FLOOR, 1 - (1 - windowOpacity) / 3) * 100) / 100;
}
