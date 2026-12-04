import type { ThemeType } from "@/ui/types";

/**
 * 默认 Clear 终端调色板。背景与前景直接取 tokens.css 的内容面
 * （--c-workspace-canvas）与主文字色（--c-text-primary）的 sRGB 等效值，终端画布与
 * 冷中性外壳同源，WebGL 渲染时与侧栏、标题栏之间没有冷暖或明度接缝。
 * 常规 ANSI 色与画布对比度 ≥ 4.4:1（接近 AA），亮色组保持可区分的同时不荧光。
 */
export const LIGHT_THEME = {
  background: "#ffffff",
  foreground: "#1b2026",
  cursor: "#1b2026",
  cursorAccent: "#ffffff",
  selectionBackground: "#4976b044",
  black: "#2f353d", red: "#b3261e", green: "#2e7d32", yellow: "#8f6200",
  blue: "#1a5fb4", magenta: "#8e3fa8", cyan: "#006b75", white: "#e6eaee",
  brightBlack: "#69717c", brightRed: "#c5221f", brightGreen: "#188038", brightYellow: "#b06000",
  brightBlue: "#1967d2", brightMagenta: "#a142f4", brightCyan: "#0f9aa6", brightWhite: "#ffffff",
};

export const DARK_THEME = {
  background: "#12161c",
  foreground: "#dfe3e8",
  cursor: "#dfe3e8",
  cursorAccent: "#12161c",
  selectionBackground: "#8fa9cc66",
  black: "#3d4550", red: "#f47067", green: "#8edb8c", yellow: "#e3b341",
  blue: "#6ea8fe", magenta: "#d2a8ff", cyan: "#56d4dd", white: "#dde2e8",
  brightBlack: "#8992a0", brightRed: "#ff938a", brightGreen: "#a9f0a4", brightYellow: "#ffcf5c",
  brightBlue: "#96c0ff", brightMagenta: "#e2c5ff", brightCyan: "#7ee7ef", brightWhite: "#f8fafc",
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

export type TerminalPalette = "default" | "warm-paper" | "nord";

export function sanitizeTerminalPalette(value: unknown): TerminalPalette {
  return value === "warm-paper" || value === "nord" ? value : "default";
}

export interface PresetAccent {
  accent: string;
  /** Accent-coloured small text; omitted where tokens.css already fits. */
  text?: string;
  /** Text on an accent fill. */
  onAccent?: string;
}

/** Each preset carries its own accent temperature so the shell, the selection
 *  bar and the terminal selection change together with the canvas. */
export const PRESET_ACCENTS: Readonly<Record<TerminalPalette, { light: PresetAccent; dark: PresetAccent }>> = Object.freeze({
  default: { light: { accent: "#4976b0" }, dark: { accent: "#6ea3ec", text: "#8bb8f5", onAccent: "#0f1720" } },
  "warm-paper": { light: { accent: "#9a6b35", text: "#7a5022", onAccent: "#ffffff" }, dark: { accent: "#c8945a", text: "#dcb07c", onAccent: "#1c140b" } },
  nord: { light: { accent: "#5e81ac", text: "#46648c", onAccent: "#ffffff" }, dark: { accent: "#88c0d0", text: "#88c0d0", onAccent: "#1f2530" } },
});

export function presetAccent(palette: TerminalPalette, dark: boolean): PresetAccent {
  return PRESET_ACCENTS[palette][dark ? "dark" : "light"];
}

export function getTerminalTheme(appTheme: ThemeType, accent?: string, palette: TerminalPalette = "default") {
  const dark = isDarkTheme(appTheme);
  const neutral = dark ? DARK_THEME : LIGHT_THEME;
  const surface = palette === "warm-paper"
    ? dark ? ["#24211e", "#e8e1d9"] : ["#fffdf8", "#302b25"]
    : palette === "nord"
      ? dark ? ["#222732", "#eceff4"] : ["#f8fafc", "#2e3440"]
      : null;
  const base = surface ? { ...neutral, background: surface[0], foreground: surface[1], cursor: surface[1], cursorAccent: surface[0] } : neutral;
  if (accent) {
    return { ...base, selectionBackground: accent + (dark ? "66" : "44") };
  }
  return base;
}
