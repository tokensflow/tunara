import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useUIStore } from "@/state/ui";
import { applyBootShellTint } from "@/styles/shell-tint-boot";
import { getTerminalTheme } from "@/styles/terminalTheme";
import { tryGetCurrentWindow } from "@/ui/lib/current-window";
import { isMac } from "@/ui/lib/platform";

const CLEAR_OPACITY_FLOOR_LIGHT = 0.72;
const CLEAR_OPACITY_FLOOR_DARK = 0.75;

function applyWindowSurface(root: HTMLElement, opacity: number, blur: boolean, dark: boolean) {
  if (opacity < 1) {
    const surfaceOpacity = blur ? opacity : Math.max(opacity, dark ? CLEAR_OPACITY_FLOOR_DARK : CLEAR_OPACITY_FLOOR_LIGHT);
    root.dataset.windowTranslucent = blur ? "blur" : "clear";
    root.style.setProperty("--window-bg-opacity", `${Math.round(surfaceOpacity * 100)}%`);
    root.style.setProperty("--window-bg-alpha", String(surfaceOpacity));
  } else {
    delete root.dataset.windowTranslucent;
    root.style.removeProperty("--window-bg-opacity");
    root.style.removeProperty("--window-bg-alpha");
  }
}

export function useTheme() {
  const theme = useUIStore((s) => s.theme);
  const accent = useUIStore((s) => s.accent);

  useEffect(() => {
    const root = document.documentElement;

    const apply = (systemDark: boolean) => {
      applyBootShellTint(root, theme, accent, systemDark);
      const background = getTerminalTheme(theme, accent).background;
      root.style.setProperty("--terminal-canvas-bg", background);
      if (isMac) {
        const rgb = Number.parseInt(background.slice(1), 16);
        root.style.setProperty("--terminal-canvas-rgb", `${rgb >> 16}, ${(rgb >> 8) & 255}, ${rgb & 255}`);
      }
    };

    if (theme === "system") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      apply(mq.matches);
      const on = (e: MediaQueryListEvent) => apply(e.matches);
      mq.addEventListener("change", on);
      return () => mq.removeEventListener("change", on);
    }
    apply(theme === "dark");
  }, [theme, accent]);

  // The native window appearance drives the vibrancy material and traffic
  // lights, so it follows the app theme instead of the system appearance.
  useEffect(() => {
    if (!isMac) return;
    tryGetCurrentWindow()?.setTheme(theme === "system" ? null : theme).catch(() => {});
  }, [theme]);

  // Single reduced-motion source: the system media query writes
  // html[data-reduce-motion], and tokens.css zeroes the motion scale under it.
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = (reduce: boolean) => {
      if (reduce) root.dataset.reduceMotion = "";
      else delete root.dataset.reduceMotion;
    };
    apply(mq.matches);
    const on = (e: MediaQueryListEvent) => apply(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const backgroundOpacity = useUIStore((s) => s.backgroundOpacity);
  const backgroundBlur = useUIStore((s) => s.backgroundBlur);
  const nativeBlurEnabled = backgroundOpacity < 1 && backgroundBlur;
  useEffect(() => {
    if (!isMac) return;
    const root = document.documentElement;
    const apply = (systemDark: boolean) => {
      const dark = theme === "dark" || (theme === "system" && systemDark);
      applyWindowSurface(root, backgroundOpacity, backgroundBlur, dark);
    };
    if (theme === "system" && backgroundOpacity < 1 && !backgroundBlur) {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      apply(mq.matches);
      const on = (e: MediaQueryListEvent) => apply(e.matches);
      mq.addEventListener("change", on);
      return () => mq.removeEventListener("change", on);
    }
    apply(false);
  }, [backgroundOpacity, backgroundBlur, theme]);

  useEffect(() => {
    if (!isMac) return;
    invoke("set_window_background_blur", { enabled: nativeBlurEnabled }).catch(() => {});
  }, [nativeBlurEnabled]);
}
