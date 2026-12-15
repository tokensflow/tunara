import { useEffect, useRef, useState } from "react";
import { useT } from "@/modules/i18n";
import { buildTerminalFontFamily } from "@/modules/terminal/lib/terminal-font";
import { useUIStore } from "@/state/ui";
import { getTerminalTheme, isDarkTheme } from "@/styles/terminalTheme";
import { IS_MAC, Segmented, Stepper } from "./controls";
import { CaretDown, Check, Icon } from "@/ui/icons";

const presets = [
  { id: "porcelain", theme: "light", terminalTheme: "default" },
  { id: "warm_paper", theme: "light", terminalTheme: "warm-paper" },
  { id: "obsidian", theme: "dark", terminalTheme: "default" },
  { id: "nord", theme: "dark", terminalTheme: "nord" },
] as const;

const fonts = [
  "JetBrains Mono",
  "SF Mono",
  "Menlo",
  "Monaco",
  "Fira Code",
  "Cascadia Code",
  "Maple Mono",
  "Iosevka",
  "Courier New",
];

export function EverydayAppearance() {
  const t = useT();
  const theme = useUIStore((s) => s.theme);
  const terminalTheme = useUIStore((s) => s.terminalTheme);
  const setTheme = useUIStore((s) => s.setTheme);
  const fontFamily = useUIStore((s) => s.fontFamily);
  const setFontFamily = useUIStore((s) => s.setFontFamily);
  const fontSize = useUIStore((s) => s.fontSize);
  const setFontSize = useUIStore((s) => s.setFontSize);
  const nerdFontFallback = useUIStore((s) => s.nerdFontFallback);
  const glass = useUIStore((s) => s.backgroundOpacity < 1);
  const setWindowMaterial = useUIStore((s) => s.setWindowMaterial);
  const chromeFade = useUIStore((s) => s.chromeFade);
  const setChromeFade = useUIStore((s) => s.setChromeFade);
  const [fontDraft, setFontDraft] = useState(fontFamily);
  const [fontMenuOpen, setFontMenuOpen] = useState(false);
  const fontPickerRef = useRef<HTMLDivElement>(null);
  const composingFont = useRef(false);
  useEffect(() => { setFontDraft(fontFamily); }, [fontFamily]);
  useEffect(() => {
    if (!fontMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!fontPickerRef.current?.contains(event.target as Node)) setFontMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [fontMenuOpen]);

  const [systemIsDark, setSystemIsDark] = useState(() => isDarkTheme("system"));
  useEffect(() => {
    if (theme !== "system") return;
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const onChange = (event: MediaQueryListEvent) => setSystemIsDark(event.matches);
    setSystemIsDark(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [theme]);

  const palette = getTerminalTheme(theme === "system" ? (systemIsDark ? "dark" : "light") : theme, undefined, terminalTheme);

  function commitFont() {
    setFontFamily(fontDraft);
    setFontDraft(useUIStore.getState().fontFamily);
  }

  return (
    <section aria-labelledby="settings-appearance-title">
      <h2 id="settings-appearance-title" className="settings-layout-heading">{t("settings.section.appearance")}</h2>
      <p className="settings-layout-hint">{t("settings.presets.hint")}</p>
      <div className="settings-presets" role="group" aria-label={t("settings.presets.title")}>
        {presets.map(({ id, theme: presetTheme, terminalTheme: presetPalette }) => (
          <button
            type="button"
            key={id}
            className="settings-preset"
            aria-pressed={theme === presetTheme && terminalTheme === presetPalette}
            onClick={() => useUIStore.setState({ theme: presetTheme, terminalTheme: presetPalette })}
          >
            <span className="settings-preset-window" aria-hidden="true" data-preset={id}>
              <span className="settings-preset-traffic"><i /><i /><i /></span>
              <span className="settings-preset-sidebar"><i /><i /><i /></span>
              <span className="settings-preset-canvas"><i /><i /><i /></span>
            </span>
            <span className="settings-preset-caption">
              <strong>{t(`settings.presets.${id}`)}</strong>
              <span className="settings-preset-check" aria-hidden="true"><Icon icon={Check} size={13} weight="bold" /></span>
            </span>
          </button>
        ))}
      </div>
      <div className="settings-appearance-grid">
        <div className="settings-appearance-controls">
          <div>
            <h3 className="settings-layout-label">{t("settings.everyday.theme")}</h3>
            <p className="settings-layout-hint">{t("settings.everyday.theme_hint")}</p>
            <Segmented
              ariaLabel={t("settings.everyday.theme")}
              options={[
                { id: "system", label: t("settings.appearance.theme.system") },
                { id: "light", label: t("settings.appearance.theme.light") },
                { id: "dark", label: t("settings.appearance.theme.dark") },
              ]}
              value={theme}
              onChange={setTheme}
            />
          </div>
          <div>
            <label className="settings-layout-label" htmlFor="settings-font-family">{t("settings.everyday.font")}</label>
            <p className="settings-layout-hint">{t("settings.everyday.font_hint")}</p>
            <div className="settings-font-controls">
              <div className="settings-font-picker" ref={fontPickerRef}>
                <input
                  id="settings-font-family"
                  className="settings-font-family"
                  list="settings-font-choices"
                  value={fontDraft}
                  onChange={(e) => setFontDraft(e.target.value)}
                  onCompositionStart={() => { composingFont.current = true; }}
                  onCompositionEnd={(e) => { composingFont.current = false; setFontDraft(e.currentTarget.value); }}
                  onBlur={() => { if (!composingFont.current) commitFont(); }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter") {
                      e.currentTarget.blur();
                      setFontMenuOpen(false);
                    } else if (e.key === "Escape" && fontMenuOpen) {
                      e.stopPropagation();
                      setFontMenuOpen(false);
                    }
                  }}
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="hover-bg settings-font-picker-toggle"
                  aria-label={t("settings.everyday.font_choices")}
                  aria-expanded={fontMenuOpen}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setFontMenuOpen((open) => !open)}
                >
                  <Icon icon={CaretDown} size={11} weight="bold" />
                </button>
                {fontMenuOpen && (
                  <div className="settings-font-menu" role="listbox" aria-label={t("settings.everyday.font_choices")}>
                    {fonts.map((font) => (
                      <button
                        key={font}
                        type="button"
                        role="option"
                        aria-selected={fontDraft.trim().toLowerCase() === font.toLowerCase()}
                        className="hover-bg settings-font-menu-item"
                        style={{ fontFamily: `"${font}", monospace` }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setFontDraft(font);
                          setFontFamily(font);
                          setFontMenuOpen(false);
                        }}
                      >
                        <span>{font}</span>
                        {fontDraft.trim().toLowerCase() === font.toLowerCase() && <Icon icon={Check} size={12} weight="bold" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <datalist id="settings-font-choices">
                {fonts.map((font) => <option key={font} value={font} />)}
              </datalist>
              <Stepper display={`${fontSize} px`} valueMinWidth={40} decrementLabel={`${t("common.decrement")} · ${t("settings.appearance.font_size")}`} incrementLabel={`${t("common.increment")} · ${t("settings.appearance.font_size")}`} onDecrement={() => setFontSize(fontSize - 1)} onIncrement={() => setFontSize(fontSize + 1)} />
            </div>
          </div>
          {IS_MAC && (
            <div className="settings-material-row">
              <div>
                <h3 className="settings-layout-label">{t("settings.material.title")}</h3>
                <p className="settings-layout-hint">{t("settings.material.hint")}</p>
              </div>
              <Segmented
                ariaLabel={t("settings.material.title")}
                options={[
                  { id: "solid", label: t("settings.material.solid") },
                  { id: "glass", label: t("settings.material.glass") },
                ]}
                value={glass ? "glass" : "solid"}
                onChange={setWindowMaterial}
              />
            </div>
          )}
          <div className="settings-material-row settings-chrome-fade-row">
            <div>
              <h3 className="settings-layout-label" id="settings-chrome-fade-title">{t("settings.chrome_fade.title")}</h3>
              <p className="settings-layout-hint">{t("settings.chrome_fade.hint")}</p>
            </div>
            <Segmented
              ariaLabel={t("settings.chrome_fade.title")}
              options={[
                { id: "mist", label: t("settings.chrome_fade.mist") },
                { id: "zen", label: t("settings.chrome_fade.zen") },
                { id: "off", label: t("settings.chrome_fade.off") },
              ]}
              value={chromeFade}
              onChange={setChromeFade}
            />
          </div>
        </div>
        <figure className="settings-preview" aria-labelledby="settings-preview-title">
          <figcaption>
            <span id="settings-preview-title"><span aria-hidden="true">›_ </span>{t("settings.everyday.preview")}</span>
            <span className="settings-preview-live">{t("settings.everyday.live")}</span>
          </figcaption>
          <div
            className="settings-preview-terminal"
            style={{
              backgroundColor: palette.background,
              color: palette.foreground,
              fontFamily: buildTerminalFontFamily(composingFont.current ? fontFamily : fontDraft, nerdFontFallback),
              fontSize,
            }}
          >
            <div><span style={{ color: palette.yellow }}>~</span> $ ls</div>
            <div className="settings-preview-files"><span style={{ color: palette.blue }}>projects</span><span>notes.md</span><span>README.md</span></div>
            <div><span style={{ color: palette.yellow }}>~</span> $ <span aria-hidden="true" className="settings-preview-cursor" style={{ background: palette.cursor }} /></div>
          </div>
        </figure>
      </div>
    </section>
  );
}
