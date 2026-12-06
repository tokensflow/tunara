export const TERMINAL_FONT_LOAD_TIMEOUT_MS = 200;

/**
 * Row height as a multiple of the font size. CJK glyphs fill nearly the whole
 * em box, so at 1.05 consecutive Chinese rows touch; 1.15 leaves a visible gap
 * while keeping box-drawing rows joined. The glyph self-check probes with the
 * same value so its verdict matches the live terminals.
 */
export const TERMINAL_LINE_HEIGHT = 1.15;

type FontLoader = (fontSpec: string) => Promise<unknown>;
export type TerminalFontLoadResult = "loaded" | "timeout" | "unsupported" | "error";

function quoteSingleFamily(fontFamily: string): string {
  const trimmed = fontFamily.trim();
  if (!trimmed) return '"JetBrains Mono"';
  if (trimmed.includes(",") || trimmed.startsWith("\"") || trimmed.startsWith("'")) return trimmed;
  if (/^(monospace|serif|sans-serif|cursive|fantasy|system-ui)$/i.test(trimmed)) return trimmed;
  return `"${trimmed.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
}

export function buildTerminalFontFamily(fontFamily: string, nerdFontFallback: boolean): string {
  const base = quoteSingleFamily(fontFamily);
  const platformFallback =
    'ui-monospace, SFMono-Regular, Menlo, "Cascadia Mono", Consolas, "Noto Sans Mono CJK SC", monospace';
  const fallback = nerdFontFallback
    ? `"Symbols Nerd Font Mono", "Symbols Nerd Font", "MesloLGS NF", ${platformFallback}`
    : platformFallback;
  return `${base}, ${fallback}`;
}

/**
 * addon-webgl 0.19 shares one TextureAtlas across every terminal whose render
 * config matches (font, theme, DPR). Page merges then leave sibling panes
 * drawing stale glyph UVs — the multi-split Codex/Grok garble that a resize
 * "fixes" (xterm.js #6038 / #6014). Stable xterm 6.1 with the upstream fix
 * has not shipped, so each session appends a unique, unused CSS font family.
 * Browsers skip unknown families, so glyphs stay on JetBrains Mono; the string
 * is only an atlas cache key.
 */
export function withAtlasIsolationFontFamily(fontFamily: string, sessionId?: string): string {
  const token = sessionId?.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48);
  return token ? `${fontFamily}, "tunara-atlas-${token}"` : fontFamily;
}

function browserFontLoader(): FontLoader | undefined {
  if (typeof document === "undefined") return undefined;
  return document.fonts?.load.bind(document.fonts);
}

export async function waitForTerminalFontReady({
  fontSize,
  fontFamily,
  nerdFontFallback,
  timeoutMs = TERMINAL_FONT_LOAD_TIMEOUT_MS,
  load = browserFontLoader(),
}: {
  fontSize: number;
  fontFamily: string;
  nerdFontFallback: boolean;
  timeoutMs?: number;
  load?: FontLoader;
}): Promise<TerminalFontLoadResult> {
  if (!load) return "unsupported";

  const fontSpec = `${fontSize}px ${buildTerminalFontFamily(fontFamily, nerdFontFallback)}`;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race<TerminalFontLoadResult>([
      load(fontSpec).then(() => "loaded", () => "error"),
      new Promise<TerminalFontLoadResult>((resolve) => {
        timer = setTimeout(() => resolve("timeout"), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
