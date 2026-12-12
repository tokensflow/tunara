import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test, type Page } from "@playwright/test";

// Pixel regression for the addon-webgl 0.19 atlas bugs backported in
// patches/@xterm__addon-webgl@0.19.0.patch (xterm.js #5883, #6042, #6055).
// It loads the same ESM bundles Vite ships, drives real WebGL in Chromium and
// compares drawn pixels with the buffer: a correct buffer with wrong pixels
// is exactly the reported corruption, so `buffer.getLine()` alone is not
// enough. Real macOS WKWebView coverage still needs a native run.

const require = createRequire(import.meta.url);
const ORIGIN = "http://webgl-atlas.test";
const assets: Record<string, [string, string]> = {
  "/xterm.mjs": [require.resolve("@xterm/xterm/lib/xterm.mjs"), "text/javascript"],
  "/xterm.css": [require.resolve("@xterm/xterm/css/xterm.css"), "text/css"],
  "/addon-webgl.mjs": [require.resolve("@xterm/addon-webgl/lib/addon-webgl.mjs"), "text/javascript"],
};

const COLS = 80;
const ROWS = 24;

// Runs in the page. Reaches into addon internals (`_renderer`, `_charAtlas`,
// TextureAtlas.maxAtlasPages) the same way upstream's WebGL tests do.
const HARNESS = `
import { Terminal } from "/xterm.mjs";
import { WebglAddon } from "/addon-webgl.mjs";
const terms = {};
const seenPages = new Set();
// Per-cell 4x4 RGB average of the renderer's own WebGL canvas.
function signatures(id) {
  const { term, addon } = terms[id];
  const canvas = addon._renderer._canvas;
  const scratch = document.createElement("canvas");
  scratch.width = canvas.width; scratch.height = canvas.height;
  const ctx = scratch.getContext("2d");
  ctx.drawImage(canvas, 0, 0);
  const { data, width } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const cw = canvas.width / term.cols, ch = canvas.height / term.rows, grid = 4, cells = [];
  for (let row = 0; row < term.rows; row++) for (let col = 0; col < term.cols; col++) {
    const sums = new Array(grid * grid * 3).fill(0), counts = new Array(grid * grid).fill(0);
    for (let y = Math.floor(row * ch); y < Math.floor((row + 1) * ch); y++) for (let x = Math.floor(col * cw); x < Math.floor((col + 1) * cw); x++) {
      const sub = Math.min(grid - 1, Math.floor(((y - row * ch) / ch) * grid)) * grid + Math.min(grid - 1, Math.floor(((x - col * cw) / cw) * grid));
      const i = (y * width + x) * 4;
      sums[sub * 3] += data[i]; sums[sub * 3 + 1] += data[i + 1]; sums[sub * 3 + 2] += data[i + 2]; counts[sub]++;
    }
    cells.push(sums.map((v, i) => v / Math.max(1, counts[Math.floor(i / 3)])));
  }
  return cells;
}
const atlas = (id) => terms[id].term._core._renderService._renderer.value._charAtlas;
const rendered = (id, action) => new Promise((resolve) => {
  const d = terms[id].term.onRender(() => { d.dispose(); resolve(); });
  action(terms[id]);
});
window.harness = {
  open(id) {
    const el = document.createElement("div");
    el.id = id;
    document.body.appendChild(el);
    const term = new Terminal({ cols: ${COLS}, rows: ${ROWS}, allowProposedApi: true, fontFamily: "monospace", fontSize: 14 });
    term.open(el);
    const addon = new WebglAddon({ preserveDrawingBuffer: true });
    term.loadAddon(addon);
    if (term._core._renderService._renderer.value !== addon._renderer) throw new Error("WebGL renderer is not active");
    terms[id] = { term, addon };
  },
  write: (id, data) => rendered(id, ({ term }) => term.write(data)),
  capture: signatures,
  // Oracle for the same buffer: wipe the atlas and model, redraw everything.
  rebuild: async (id) => {
    await rendered(id, ({ term, addon }) => { addon.clearTextureAtlas(); term.refresh(0, term.rows - 1); });
    return signatures(id);
  },
  clearAtlas: (id) => terms[id].addon.clearTextureAtlas(),
  sharesAtlas: (a, b) => atlas(a) === atlas(b),
  pageCount: (id) => atlas(id).pages.length,
  pageSizes: (id) => atlas(id).pages.map((p) => p.canvas.width),
  // Remember every page canvas the atlas has held, then count the ones it has
  // dropped that still hold a backing store (GPU memory freed only on GC).
  trackPages: (id) => { for (const p of atlas(id).pages) seenPages.add(p.canvas); },
  liveDroppedPages: (id) => [...seenPages].filter((c) => c.width > 0 && !atlas(id).pages.some((p) => p.canvas === c)).length,
  // A small page budget makes merges happen within a few frames instead of minutes.
  setMaxAtlasPages: (id, max) => { atlas(id).constructor.maxAtlasPages = max ?? undefined; },
  line: (id, y) => terms[id].term.buffer.active.getLine(y)?.translateToString(true),
};
`;

type HarnessFn = "open" | "write" | "capture" | "rebuild" | "clearAtlas" | "sharesAtlas" | "pageCount" | "pageSizes" | "trackPages" | "liveDroppedPages" | "setMaxAtlasPages" | "line";

function call<T>(page: Page, fn: HarnessFn, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ({ fn, args }) => (window as unknown as { harness: Record<string, (...a: unknown[]) => unknown> }).harness[fn](...args),
    { fn, args },
  ) as Promise<T>;
}

async function openHarness(page: Page) {
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") {
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><link rel="stylesheet" href="/xterm.css"><body style="margin:0;background:#000"><script type="module">${HARNESS}</script></body>`,
      });
    }
    const asset = assets[path];
    return asset ? route.fulfill({ contentType: asset[1], body: readFileSync(asset[0]) }) : route.abort();
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => "harness" in window);
}

// Deterministic version of tunara_glyph_stress.py: cursor-addressed full
// redraws of true-color CJK plus ASCII, enough distinct glyphs to merge pages.
function stressFrame(frame: number): string {
  let seed = 20261105 + frame * 7919;
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) >>> 0; return seed % n; };
  let out = `\x1b[2;1H\x1b[0mframe=${frame} ASCII 0123456789 ABC xyz\x1b[K`;
  for (let row = 3; row <= ROWS; row++) {
    out += `\x1b[${row};1H\x1b[0m${String(row).padStart(3, "0")} abcXYZ | `;
    for (let col = 15; col + 2 <= COLS; col += 2) {
      out += `\x1b[38;2;${32 + rand(192)};${32 + rand(192)};${32 + rand(192)}m${String.fromCodePoint(0x4e00 + rand(0x51a6))}`;
    }
    out += "\x1b[0m\x1b[K";
  }
  return out;
}

const HEADER = "HEADER_REF 0123456789 abcXYZ";

function garbledCells(actual: number[][], reference: number[][], cells = actual.map((_, i) => i)) {
  return cells.filter((i) => actual[i].some((v, c) => Math.abs(v - reference[i][c]) > 14));
}

test.describe("addon-webgl atlas corruption regressions", () => {
  test.describe.configure({ timeout: 90_000 });

  test("one terminal keeps every cell correct across atlas page merges (#5883)", async ({ page }) => {
    await openHarness(page);
    await call(page, "open", "a");
    await call(page, "setMaxAtlasPages", "a", 4);
    await call(page, "write", "a", `\x1b[1;1H${HEADER}`);
    for (let frame = 0; frame < 40; frame++) await call(page, "write", "a", stressFrame(frame));

    const pages = await call<number>(page, "pageCount", "a");
    const drawn = await call<number[][]>(page, "capture", "a");
    expect(await call(page, "line", "a", 0)).toBe(HEADER);
    const bad = garbledCells(drawn, await call<number[][]>(page, "rebuild", "a"));
    expect(bad, `garbled cells ${bad.slice(0, 12).join(",")} (atlas pages ${pages})`).toEqual([]);
    await call(page, "setMaxAtlasPages", "a", null);
  });

  // Tunara clears the shared atlas every few seconds under output pressure.
  // Stock 0.19 kept merged pages at full size through a clear and left merged-
  // away canvases to GC, so WKWebView's WebContent grew to ~8 GB and was killed.
  test("atlas memory stays bounded across merges and repeated clears", async ({ page }) => {
    await openHarness(page);
    await call(page, "open", "a");
    await call(page, "setMaxAtlasPages", "a", 4);
    let merged = false;
    for (let frame = 0; frame < 40; frame++) {
      await call(page, "write", "a", stressFrame(frame));
      await call(page, "trackPages", "a");
      merged ||= (await call<number[]>(page, "pageSizes", "a")).some((size) => size > 512);
      if (frame % 10 === 9) await call(page, "clearAtlas", "a");
    }
    expect(merged, "stress frames should have merged atlas pages").toBe(true);
    expect(await call<number>(page, "liveDroppedPages", "a")).toBe(0);
    await call(page, "clearAtlas", "a");
    expect(await call<number[]>(page, "pageSizes", "a")).toEqual([512]);
    await call(page, "write", "a", `\x1b[1;1H${HEADER}`);
    const bad = garbledCells(await call<number[][]>(page, "capture", "a"), await call<number[][]>(page, "rebuild", "a"));
    expect(bad, `garbled cells after clears ${bad.slice(0, 12).join(",")}`).toEqual([]);
    await call(page, "setMaxAtlasPages", "a", null);
  });

  for (const scenario of ["merge", "clear"] as const) {
    test(`a second terminal sharing the atlas survives the other's ${scenario} (#${scenario === "merge" ? 6042 : 6055})`, async ({ page }) => {
      await openHarness(page);
      await call(page, "open", "a");
      await call(page, "open", "b");
      expect(await call(page, "sharesAtlas", "a", "b")).toBe(true);
      if (scenario === "merge") await call(page, "setMaxAtlasPages", "a", 4);

      await call(page, "write", "b", ` ${HEADER}`);
      const reference = await call<number[][]>(page, "capture", "b");

      if (scenario === "clear") await call(page, "clearAtlas", "a");
      for (let frame = 0; frame < (scenario === "merge" ? 30 : 1); frame++) await call(page, "write", "a", stressFrame(frame));
      // Render B without touching row 1, like an idle but visible pane.
      await call(page, "write", "b", "\x1b[24;1Hx");
      expect(await call(page, "line", "b", 0)).toBe(` ${HEADER}`);
      const headerCells = Array.from({ length: HEADER.length }, (_, i) => i + 1);
      const bad = garbledCells(await call<number[][]>(page, "capture", "b"), reference, headerCells);
      expect(bad, `terminal B header cells garbled: ${bad.join(",")}`).toEqual([]);
      await call(page, "setMaxAtlasPages", "a", null);
    });
  }
});
