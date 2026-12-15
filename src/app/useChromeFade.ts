import { useEffect } from "react";
import { useUIStore } from "@/state/ui";

/**
 * Projects the Chrome Fade preference onto <html>. Each region (titlebar,
 * sidebar, status bar, inspector) wakes on its own through :hover and
 * :focus-within in globals.css; an open overlay such as ⌘K keeps every region
 * awake until it closes.
 */
export function useChromeFade() {
  const mode = useUIStore((s) => s.chromeFade);
  const overlayOpen = useUIStore((s) => s.overlay !== null || s.hostKeyPrompts.length > 0 || s.keyboardInteractivePrompts.length > 0);

  useEffect(() => {
    document.documentElement.dataset.chromeFade = mode;
  }, [mode]);

  useEffect(() => {
    const root = document.documentElement;
    if (overlayOpen) root.dataset.chromeAwake = "";
    else delete root.dataset.chromeAwake;
  }, [overlayOpen]);
}
