import type { Terminal } from "@xterm/xterm";

/**
 * Light/dark negotiation for TUIs (HerdR, Neovim, Helix, lazygit …):
 * - `CSI ? 996 n` asks for the current appearance; the reply is
 *   `CSI ? 997 ; 1 n` (dark) or `CSI ? 997 ; 2 n` (light).
 * - DEC private mode 2031 subscribes to unsolicited `?997` reports whenever the
 *   appearance flips; `CSI ? 2031 $ p` (DECRQM) reports whether it is set.
 * OSC 10/11 colour queries are answered by xterm itself from the live theme,
 * so the appearance reported here is derived from that same background.
 */
export const COLOR_SCHEME_MODE = 2031;

export function colorSchemeReport(dark: boolean): string {
  return `\x1b[?997;${dark ? 1 : 2}n`;
}

/** True when a `#rrggbb[aa]` background is perceptually dark (alpha ignored). */
export function isDarkBackground(background: string | undefined): boolean | undefined {
  if (!background || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(background)) return undefined;
  const n = Number.parseInt(background.slice(1, 7), 16);
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
  // Mid-grey (#777) splits light from dark the way OSC 11 consumers do.
  return luminance < 0.18;
}

type Params = Array<number | number[]>;

export interface TerminalColorSchemeOptions {
  /** Forward replies straight to the PTY writer, like DA1 replies. */
  sendInput: (data: string) => void;
}

const appearanceListeners = new WeakMap<Terminal, () => void>();

/** Call after `term.options.theme` changes; reports a flip to subscribed apps. */
export function notifyTerminalAppearance(term: Terminal): void {
  appearanceListeners.get(term)?.();
}

export function registerTerminalColorSchemeHandler(term: Terminal, options: TerminalColorSchemeOptions): () => void {
  const isDark = () => isDarkBackground(term.options.theme?.background) ?? document.documentElement.classList.contains("dark");
  let reporting = false;
  let lastDark = isDark();
  const hasMode = (params: Params) => params.some((param) => param === COLOR_SCHEME_MODE);
  const disposables = [
    term.parser.registerCsiHandler({ prefix: "?", final: "n" }, (params) => {
      if (params.length !== 1 || params[0] !== 996) return false;
      options.sendInput(colorSchemeReport(isDark()));
      return true;
    }),
    // Return false so xterm still applies the other modes in the same sequence.
    term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
      if (hasMode(params)) {
        reporting = true;
        lastDark = isDark();
      }
      return false;
    }),
    term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
      if (hasMode(params)) reporting = false;
      return false;
    }),
    term.parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, (params) => {
      if (params[0] !== COLOR_SCHEME_MODE) return false;
      options.sendInput(`\x1b[?${COLOR_SCHEME_MODE};${reporting ? 1 : 2}$y`);
      return true;
    }),
  ];
  appearanceListeners.set(term, () => {
    const dark = isDark();
    if (dark === lastDark) return;
    lastDark = dark;
    if (reporting) options.sendInput(colorSchemeReport(dark));
  });
  return () => {
    appearanceListeners.delete(term);
    for (const disposable of disposables) disposable.dispose();
  };
}
