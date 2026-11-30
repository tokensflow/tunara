import type { ThemeType } from "@/ui/types";

/**
 * Default Glass II terminal palettes. Background and foreground are the sRGB
 * reading-glass canvas (--c-workspace-canvas) and primary ink
 * (--c-text-primary) from tokens.css, so the WebGL canvas meets the sidebar
 * and titlebar without a temperature or lightness seam. ANSI hues keep their
 * slots and legibility: regular colors stay ≥ 4.4:1 on the light canvas and
 * the bright group stays distinct without turning fluorescent.
 */
export const LIGHT_THEME = {
  background: "#f9fbfc",
  foreground: "#1c292e",
  cursor: "#1c292e",
  cursorAccent: "#f9fbfc",
  selectionBackground: "#3a756f44",
  black: "#2f3b40", red: "#b3261e", green: "#2e7d32", yellow: "#8f6200",
  blue: "#1a5fb4", magenta: "#8e3fa8", cyan: "#006b75", white: "#e4ecef",
  brightBlack: "#5f7178", brightRed: "#c5221f", brightGreen: "#188038", brightYellow: "#b06000",
  brightBlue: "#1967d2", brightMagenta: "#a142f4", brightCyan: "#0f9aa6", brightWhite: "#ffffff",
};

export const DARK_THEME = {
  background: "#0e181e",
  foreground: "#edf3f5",
  cursor: "#edf3f5",
  cursorAccent: "#0e181e",
  selectionBackground: "#9dcdc766",
  black: "#33444d", red: "#f47067", green: "#8edb8c", yellow: "#e3b341",
  blue: "#6ea8fe", magenta: "#d2a8ff", cyan: "#56d4dd", white: "#dce6ea",
  brightBlack: "#7d929c", brightRed: "#ff938a", brightGreen: "#a9f0a4", brightYellow: "#ffcf5c",
  brightBlue: "#96c0ff", brightMagenta: "#e2c5ff", brightCyan: "#7ee7ef", brightWhite: "#f7fbfc",
};

/** Named terminal palettes that used to tint the shell. Cleared on every
 *  theme apply so an upgraded session cannot keep Catppuccin / Tokyo Night
 *  inline tokens after those presets were removed. */
export const SHELL_TINT_KEYS: readonly string[] = Object.freeze([
  "--c-bg-white", "--c-bg-1", "--c-bg-2", "--c-bg-3", "--c-bg-hover",
  "--c-border-1", "--c-border-2", "--c-border-3", "--c-control-border",
  "--c-text-primary", "--c-text-2", "--c-text-3", "--c-text-4",
  "--c-text-5", "--c-text-6", "--c-text-7",
  "--c-bg-white-glass", "--c-bg-1-glass", "--c-bg-2-glass", "--c-bg-glass-fallback",
]);

export function isDarkTheme(theme: ThemeType): boolean {
  if (theme === "dark") return true;
  if (theme === "system") return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  return false;
}

// 终端搜索高亮。xterm 的 decoration 色值走 canvas/WebGL，不吃 CSS 变量，
// 只能在这里按解析后的终端主题明暗二选一。暗底沿用原 #e8a960；亮底同色系
// 加深，否则 44 透明度的浅橙在白底上几乎不可见。
const SEARCH_DECORATIONS_DARK = {
  matchBackground: "#e8a96044",
  matchOverviewRuler: "#e8a960",
  activeMatchBackground: "#e8a960aa",
  activeMatchColorOverviewRuler: "#e8a960",
};

const SEARCH_DECORATIONS_LIGHT = {
  matchBackground: "#d9822b3a",
  matchOverviewRuler: "#d9822b",
  activeMatchBackground: "#d9822b90",
  activeMatchColorOverviewRuler: "#d9822b",
};

export function getSearchDecorations(appTheme: ThemeType) {
  return isDarkTheme(appTheme) ? SEARCH_DECORATIONS_DARK : SEARCH_DECORATIONS_LIGHT;
}

// xterm 按单元格实际背景提升前景对比度。亮底 TUI 常用「常规色底 + 亮色字」
// 标记选中行（如 HerdR 的青底亮青字），没有下限时两者几乎同色不可读。
// 3:1 保证这类组合可读，又不压暗亮色组在画布上的层次（亮色组 ≥ 3:1）。
// 深色调色板刻意保留低对比的 black 槽位，不启用。
const LIGHT_MINIMUM_CONTRAST_RATIO = 3;
const DARK_MINIMUM_CONTRAST_RATIO = 1;

export function getTerminalMinimumContrastRatio(appTheme: ThemeType): number {
  return isDarkTheme(appTheme) ? DARK_MINIMUM_CONTRAST_RATIO : LIGHT_MINIMUM_CONTRAST_RATIO;
}

/** Ghostty-style background opacity: only the cell background gets alpha; glyphs stay opaque. */
export function withBackgroundOpacity<T extends { background: string }>(theme: T, opacity: number): T {
  if (!(opacity < 1) || !/^#[0-9a-f]{6}$/i.test(theme.background)) return theme;
  const alpha = Math.round(Math.max(0, opacity) * 255).toString(16).padStart(2, "0");
  return { ...theme, background: theme.background + alpha };
}

export function getTerminalTheme(appTheme: ThemeType, accent?: string) {
  const base = isDarkTheme(appTheme) ? DARK_THEME : LIGHT_THEME;
  if (accent) {
    const dark = isDarkTheme(appTheme);
    return { ...base, selectionBackground: accent + (dark ? "66" : "44") };
  }
  return base;
}
