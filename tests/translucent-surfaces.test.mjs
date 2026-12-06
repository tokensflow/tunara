import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(resolve(root, path), "utf8");
const tokensCss = read("src/styles/tokens.css");
const globalsCss = read("src/styles/globals.css");

const ruleBody = (css, selector) => {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `missing rule ${selector}`);
  return css.slice(start, css.indexOf("}", start));
};
const declaration = (body, name) => {
  const value = body.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();
  const alias = value?.match(/^var\((--[\w-]+)\)$/);
  return alias ? declaration(body, alias[1]) ?? value : value;
};

const translucent = ruleBody(globalsCss, "html[data-window-translucent]");
const darkTranslucent = ruleBody(globalsCss, "html.dark[data-window-translucent]");
const overlays = ruleBody(globalsCss, 'html[data-window-translucent] [role="listbox"]');

test("every border tier has a solid twin and follows the window opacity", () => {
  for (const tier of [1, 2, 3]) {
    for (const theme of [":root", ".dark"]) {
      const body = ruleBody(tokensCss, theme);
      assert.equal(declaration(body, `--c-border-${tier}-solid`), declaration(body, `--c-border-${tier}`), `${theme} border ${tier}`);
    }
    assert.equal(declaration(translucent, `--c-border-${tier}`), `color-mix(in srgb, var(--c-border-${tier}-solid) var(--window-bg-opacity), transparent)`);
    assert.equal(declaration(overlays, `--c-border-${tier}`), `var(--c-border-${tier}-solid)`);
  }
});

test("workspace fields and selections become translucent instead of keeping solid fills", () => {
  for (const body of [translucent, darkTranslucent]) {
    for (const token of ["--c-workspace-field", "--c-workspace-selection"]) {
      const value = declaration(body, token);
      assert.match(value ?? "", /, transparent\)$/, `${token} must blend with the wallpaper`);
      assert.doesNotMatch(value, /-solid\) \d+%, var\(/, `${token} must not mix two opaque fills`);
    }
  }
  assert.equal(declaration(overlays, "--c-workspace-selection"), "var(--c-workspace-selection-solid)");
});

test("dark translucent secondary text is lifted, never dimmed", () => {
  const lightness = (value) => Number(value.match(/oklch\(([\d.]+)%/)[1]);
  const dark = ruleBody(tokensCss, ".dark");
  for (const tier of [3, 4, 5, 6]) {
    const token = `--c-text-${tier}`;
    assert.ok(lightness(declaration(darkTranslucent, token)) > lightness(declaration(dark, token)), token);
  }
});

test("clear translucent mode reinforces text contrast in both light and dark themes", () => {
  const lightness = (value) => Number(value.match(/oklch\(([\d.]+)%/)[1]);
  const light = ruleBody(tokensCss, ":root");
  const dark = ruleBody(tokensCss, ".dark");
  const lightClear = ruleBody(globalsCss, 'html:not(.dark)[data-window-translucent="clear"]');
  const darkClear = ruleBody(globalsCss, 'html.dark[data-window-translucent="clear"]');
  for (const token of ["--c-text-2", "--c-text-3", "--c-text-4", "--c-text-5", "--c-text-6", "--c-text-7", "--c-accent-text"]) {
    assert.ok(lightness(declaration(lightClear, token)) < lightness(declaration(light, token)), `light ${token}`);
    assert.ok(lightness(declaration(darkClear, token)) > lightness(declaration(dark, token)), `dark ${token}`);
  }
  for (const tier of [3, 4, 5, 6]) {
    const token = `--c-text-${tier}`;
    assert.ok(lightness(declaration(darkClear, token)) > lightness(declaration(darkTranslucent, token)), `dark clear ${token}`);
  }
});

test("the status bar shares the terminal canvas tint instead of punching a hole", () => {
  assert.match(globalsCss, /html\[data-window-translucent\] \[data-terminal-canvas="true"\],\nhtml\[data-window-translucent\] \.tunara-statusbar \{\n  background: rgba\(var\(--terminal-canvas-rgb\), var\(--window-bg-alpha\)\);/);
  const holes = globalsCss.slice(globalsCss.indexOf("html[data-window-translucent] .tunara-translucent-layer,"));
  assert.doesNotMatch(holes.slice(0, holes.indexOf("{")), /tunara-statusbar/);
});

test("the grid-centring padding never exposes xterm.css's black viewport", () => {
  assert.equal(declaration(ruleBody(globalsCss, ".xterm .xterm-viewport"), "background-color"), "transparent");
});

test("sidebar and Inspector drawers stay opaque over the terminal on glass", () => {
  const start = globalsCss.indexOf("/* Overlays never show the desktop through");
  assert.notEqual(start, -1);
  const body = globalsCss.slice(start, globalsCss.indexOf("}", start));
  assert.match(body, /\.tunara-sidebar\[data-overlay="true"\],/);
  assert.match(body, /\.tunara-panel\[data-overlay="true"\],/);
  assert.equal(declaration(body, "--c-workspace-rail"), "var(--c-workspace-rail-solid)");
  assert.equal(declaration(body, "--c-workspace-tools"), "var(--c-workspace-tools-solid)");
});

test("Find sits in the top-right corner instead of over the prompt rows", () => {
  const body = ruleBody(read("src/styles/components.css"), ".terminal-search-bar-div");
  assert.equal(declaration(body, "left"), "auto");
  assert.notEqual(declaration(body, "top"), "38px");
});
