import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useUIStore } from "@/state/ui";
import { applyBootShellTint } from "@/styles/shell-tint-boot";
import { getTerminalTheme } from "@/styles/terminalTheme";
import { isMac } from "@/ui/lib/platform";
import { effectiveWindowOpacity, readingOpacity } from "@/ui/lib/window-opacity";

const REDUCE_TRANSPARENCY_QUERY = "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)";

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

  // Reduced transparency, increased contrast and forced colours all make the
  // whole window opaque: no window alpha, no native blur.
  useEffect(() => {
    const mq = window.matchMedia(REDUCE_TRANSPARENCY_QUERY);
    const apply = (reduce: boolean) => useUIStore.setState({ reduceTransparency: reduce });
    apply(mq.matches);
    const on = (e: MediaQueryListEvent) => apply(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const backgroundOpacity = useUIStore(effectiveWindowOpacity);
  const nativeBlurEnabled = useUIStore((s) => effectiveWindowOpacity(s) < 1 && s.backgroundBlur);
  useEffect(() => {
    if (!isMac) return;
    const root = document.documentElement;
    const translucent = backgroundOpacity < 1;
    const vars = ["--window-bg-opacity", "--window-bg-alpha", "--window-reading-opacity", "--window-reading-alpha"];
    if (translucent) {
      const reading = readingOpacity(backgroundOpacity);
      root.dataset.windowTranslucent = "";
      root.style.setProperty(vars[0], `${Math.round(backgroundOpacity * 100)}%`);
      root.style.setProperty(vars[1], String(backgroundOpacity));
      root.style.setProperty(vars[2], `${Math.round(reading * 100)}%`);
      root.style.setProperty(vars[3], String(reading));
    } else {
      delete root.dataset.windowTranslucent;
      for (const name of vars) root.style.removeProperty(name);
    }
  }, [backgroundOpacity]);

  useEffect(() => {
    if (!isMac) return;
    invoke("set_window_background_blur", { enabled: nativeBlurEnabled }).catch(() => {});
  }, [nativeBlurEnabled]);
}
