import { Terminal, type ILinkHandler } from "@xterm/xterm";
import type { CursorStyle } from "@/state/ui";
import type { ThemeType } from "@/ui/types";
import { getTerminalMinimumContrastRatio, getTerminalTheme, withBackgroundOpacity, type TerminalPalette } from "@/styles/terminalTheme";
import { buildTerminalFontFamily, TERMINAL_LINE_HEIGHT, withAtlasIsolationFontFamily } from "./terminal-font.ts";

interface TerminalInstanceOptions {
  fontSize: number;
  fontFamily: string;
  nerdFontFallback: boolean;
  scrollback: number;
  theme: ThemeType;
  accent: string;
  terminalTheme?: TerminalPalette;
  cursorBlink: boolean;
  cursorStyle: CursorStyle;
  screenReaderMode: boolean;
  optionAsMeta?: boolean;
  backgroundOpacity?: number;
  atlasIsolationKey?: string;
  linkHandler?: ILinkHandler | null;
}

export function createTerminalInstance({
  fontSize,
  fontFamily,
  nerdFontFallback,
  scrollback,
  theme,
  accent,
  terminalTheme,
  cursorBlink,
  cursorStyle,
  screenReaderMode,
  optionAsMeta = false,
  backgroundOpacity = 1,
  atlasIsolationKey,
  linkHandler,
}: TerminalInstanceOptions): Terminal {
  return new Terminal({
    fontFamily: withAtlasIsolationFontFamily(
      buildTerminalFontFamily(fontFamily, nerdFontFallback),
      atlasIsolationKey,
    ),
    fontSize,
    lineHeight: TERMINAL_LINE_HEIGHT,
    theme: withBackgroundOpacity(getTerminalTheme(theme, accent, terminalTheme), backgroundOpacity),
    allowTransparency: backgroundOpacity < 1,
    minimumContrastRatio: getTerminalMinimumContrastRatio(theme),
    cursorBlink,
    cursorStyle,
    cursorInactiveStyle: "outline",
    screenReaderMode,
    macOptionIsMeta: optionAsMeta,
    scrollback,
    wordSeparator: " ()[]{}'\";,",
    // Right-click selects the word under the cursor (iTerm/Terminal.app behaviour)
    // when there's no existing selection, so the context-menu Copy targets it.
    rightClickSelectsWord: true,
    allowProposedApi: true,
    linkHandler,
  });
}
