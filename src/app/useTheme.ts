import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useUIStore } from "@/state/ui";
import { applyBootShellTint } from "@/styles/shell-tint-boot";
import { getTerminalTheme } from "@/styles/terminalTheme";
import { tryGetCurrentWindow } from "@/ui/lib/current-window";
import { isMac } from "@/ui/lib/platform";

export function useTheme() {
  const theme = useUIStore((s) => s.theme);
  const accent = useUIStore((s) => s.accent);
  const terminalTheme = useUIStore((s) => s.terminalTheme);
  const backgroundOpacity = useUIStore((s) => s.backgroundOpacity);
  const backgroundBlur = useUIStore((s) => s.backgroundBlur);
  const fontLigatures = useUIStore((s) => s.fontLigatures);

  useEffect(() => {
    document.documentElement.dataset.fontLigatures = fontLigatures ? "on" : "off";
  }, [fontLigatures]);

  useEffect(() => {
    const root = document.documentElement;

    const apply = (dark: boolean) => {
      applyBootShellTint(root, theme, accent, dark, terminalTheme);
      const background = getTerminalTheme(dark ? "dark" : "light", undefined, terminalTheme).background;
      root.style.setProperty("--terminal-canvas-bg", background);
      if (isMac) {
        const rgb = Number.parseInt(background.slice(1), 16);
        root.style.setProperty("--terminal-canvas-rgb", `${rgb >> 16}, ${(rgb >> 8) & 255}, ${rgb & 255}`);
        if (backgroundOpacity < 1) {
          const opacity = backgroundBlur ? backgroundOpacity : Math.max(backgroundOpacity, dark ? 0.75 : 0.72);
          root.dataset.windowTranslucent = backgroundBlur ? "blur" : "clear";
          root.style.setProperty("--window-bg-opacity", `${Math.round(opacity * 100)}%`);
          root.style.setProperty("--window-bg-alpha", String(opacity));
        } else {
          delete root.dataset.windowTranslucent;
          root.style.removeProperty("--window-bg-opacity");
          root.style.removeProperty("--window-bg-alpha");
        }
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
  }, [theme, accent, terminalTheme, backgroundOpacity, backgroundBlur]);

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

  const nativeBlurEnabled = backgroundOpacity < 1 && backgroundBlur;
  useEffect(() => {
    if (!isMac) return;
    invoke("set_window_background_blur", { enabled: nativeBlurEnabled }).catch(() => {});
  }, [nativeBlurEnabled]);
}
