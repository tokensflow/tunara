import assert from "node:assert/strict";
import test from "node:test";
import xterm from "@xterm/xterm";

import {
  buildTerminalSearchSnippet,
  compileTerminalSearch,
  createLatestSearchRunner,
  createTerminalSearchCache,
  groupTerminalSearchMatches,
  searchTerminalSources,
  stringOffsetToCellColumn,
} from "../src/modules/terminal/lib/cross-session-search.ts";

function source(sessionId, lines, blocks) {
  return { sessionId, lineCount: lines.length, readLine: (row) => lines[row], blocks };
}

const immediate = () => Promise.resolve();

test("compileTerminalSearch supports plain, case-sensitive and regex modes", () => {
  const plain = compileTerminalSearch("error", { regex: false, caseSensitive: false });
  assert.ok(plain.ok);
  assert.deepEqual(plain.find("Build ERROR here"), { start: 6, end: 11 });
  const cased = compileTerminalSearch("error", { regex: false, caseSensitive: true });
  assert.ok(cased.ok);
  assert.equal(cased.find("Build ERROR here"), null);
  const regex = compileTerminalSearch("exit \\d+", { regex: true, caseSensitive: false });
  assert.ok(regex.ok);
  assert.deepEqual(regex.find("process EXIT 127"), { start: 8, end: 16 });
  assert.equal(regex.find("process exit"), null);
});

test("plain case-insensitive search maps lowercase expansions to source offsets", async (t) => {
  for (const [query, line, expected] of [
    ["x", "İX", { start: 1, end: 2 }],
    ["İ", "aİz", { start: 1, end: 2 }],
    ["İx", "İİXz", { start: 1, end: 3 }],
    ["i", "İX", { start: 0, end: 1 }],
    ["\u0307", "İX", { start: 0, end: 1 }],
    ["x", "😀İX", { start: 3, end: 4 }],
    ["k", "KKk", { start: 0, end: 1 }],
    ["error_code", "bad_code ERROR_CODE error_code", { start: 9, end: 19 }],
    ["😀x", "İ😀Xz", { start: 1, end: 4 }],
    ["ος", "İΟΣ", { start: 1, end: 3 }],
    ["missing", "İX", null],
    ["x", "", null],
  ]) {
    await t.test(`${JSON.stringify(query)} in ${JSON.stringify(line)}`, () => {
      const compiled = compileTerminalSearch(query, { regex: false, caseSensitive: false });
      assert.ok(compiled.ok);
      assert.deepEqual(compiled.find(line), expected);
    });
  }
});

test("compileTerminalSearch rejects empty queries and invalid regex, skips zero-width matches", () => {
  assert.deepEqual(compileTerminalSearch("", { regex: false, caseSensitive: false }), { ok: false, reason: "empty" });
  assert.deepEqual(compileTerminalSearch("(", { regex: true, caseSensitive: false }), { ok: false, reason: "invalid-regex" });
  const zeroWidth = compileTerminalSearch("^|b", { regex: true, caseSensitive: false });
  assert.ok(zeroWidth.ok);
  assert.deepEqual(zeroWidth.find("abc"), { start: 1, end: 2 });
  const onlyZeroWidth = compileTerminalSearch("^", { regex: true, caseSensitive: false });
  assert.ok(onlyZeroWidth.ok);
  assert.equal(onlyZeroWidth.find("abc"), null);
  // Stateful /g regex is reset per line.
  const repeat = compileTerminalSearch("a", { regex: true, caseSensitive: true });
  assert.ok(repeat.ok);
  assert.deepEqual(repeat.find("xa"), { start: 1, end: 2 });
  assert.deepEqual(repeat.find("a"), { start: 0, end: 1 });
});

test("searchTerminalSources scans every session newest-row-first and caps results", async () => {
  const compiled = compileTerminalSearch("hit", { regex: false, caseSensitive: false });
  assert.ok(compiled.ok);
  const sources = [
    source("a", ["hit 0", "miss", "hit 2"]),
    source("b", ["hit 0", "hit 1", "hit 2", "hit 3"]),
  ];
  const all = await searchTerminalSources(sources, compiled.find, { yieldToHost: immediate });
  assert.equal(all.done, true);
  assert.equal(all.cancelled, false);
  assert.equal(all.truncated, false);
  assert.deepEqual(all.matches.map((m) => `${m.sessionId}:${m.row}`), ["a:2", "a:0", "b:3", "b:2", "b:1", "b:0"]);
  assert.equal(all.scannedLines, 7);

  const perSession = await searchTerminalSources(sources, compiled.find, { yieldToHost: immediate, maxResultsPerSession: 2 });
  assert.deepEqual(perSession.matches.map((m) => `${m.sessionId}:${m.row}`), ["a:2", "a:0", "b:3", "b:2"]);
  assert.equal(perSession.truncated, true);

  const global = await searchTerminalSources(sources, compiled.find, { yieldToHost: immediate, maxResults: 3 });
  assert.deepEqual(global.matches.map((m) => `${m.sessionId}:${m.row}`), ["a:2", "a:0", "b:3"]);
  assert.equal(global.truncated, true);
});

test("searchTerminalSources yields in slices and stops when superseded", async () => {
  const compiled = compileTerminalSearch("x", { regex: false, caseSensitive: false });
  assert.ok(compiled.ok);
  const lines = Array.from({ length: 5_000 }, (_, i) => (i % 10 === 0 ? "x marks" : "plain"));
  let clock = 0;
  let yields = 0;
  const runner = createLatestSearchRunner();
  const run = runner.begin();
  const progress = [];
  const outcome = await searchTerminalSources([source("s", lines)], compiled.find, {
    now: () => (clock += 1),
    sliceBudgetMs: 1,
    yieldToHost: async () => {
      yields += 1;
      if (yields === 2) runner.begin();
    },
    isCancelled: run.isCancelled,
    onProgress: (snapshot) => progress.push(snapshot),
  });
  assert.equal(outcome.cancelled, true);
  assert.equal(outcome.done, false);
  assert.equal(yields, 2);
  assert.ok(outcome.scannedLines < lines.length);
  assert.ok(progress.length >= 1);
  assert.ok(progress.every((snapshot) => !snapshot.done));
});

test("cached search follows real xterm scrollback and re-reads only dirty ranges", async (t) => {
  const terminal = new xterm.Terminal({ cols: 80, rows: 8, scrollback: 256 });
  const cache = createTerminalSearchCache(terminal);
  t.after(() => { cache.dispose(); terminal.dispose(); });
  const write = (text) => new Promise((resolve) => terminal.write(text, resolve));
  await write(Array.from({ length: 270 }, (_, i) =>
    `BUILD ${i} ${i % 31 === 0 ? "😀İ ERROR" : "ok"}\r\n`).join("") + "ERROR old");

  async function verify(query, options = { regex: false, caseSensitive: false }, limits = {}) {
    const buffer = terminal.buffer.normal;
    const readLine = (row) => buffer.getLine(row)?.translateToString(true);
    const source = { sessionId: "real", lineCount: buffer.length, readLine };
    const { find } = compileTerminalSearch(query, options);
    const expected = await searchTerminalSources([source], find, { ...limits, yieldToHost: immediate });
    let reads = 0;
    const actual = await searchTerminalSources([{
      ...source,
      cache,
      readLine: (row) => { reads++; return readLine(row); },
    }], find, { ...limits, yieldToHost: immediate });
    assert.deepEqual(actual, expected);
    return { reads, ...actual };
  }

  assert.equal((await verify("err")).reads, 264);
  assert.equal((await verify("err")).reads, 8);
  assert.equal((await verify("error")).reads, 8);
  const limited = await verify("error", undefined, { maxResultsPerSession: 2 });
  assert.equal(limited.matches.length, 2);
  assert.equal(limited.truncated, true);

  await write("\r\x1b[2KERROR changed");
  assert.equal((await verify("error")).matches[0].text, "ERROR changed");
  const beforeScroll = (await verify("error")).matches.find(({ text }) => text.includes("BUILD 248"));
  await write("\r\nERROR appended");
  const afterScroll = await verify("error");
  assert.ok(afterScroll.reads < 264);
  assert.equal(afterScroll.matches.find(({ text }) => text === beforeScroll.text).row, beforeScroll.row - 1);
  assert.equal(afterScroll.matches[0].text, "ERROR appended");

  await write("\x1b[?1049hERROR alt");
  assert.equal((await verify("error alt")).matches.length, 0);
  await write("\x1b[?1049l");
  const regex = { regex: true, caseSensitive: false };
  await verify("error|^", regex);
  assert.ok((await verify("error|^", regex)).reads < 264);

  terminal.resize(9, 8);
  assert.ok((await verify("error")).reads > 132);
  terminal.clear();
  assert.equal((await verify("build")).matches.length, 0);
  await write("fresh\r\n".repeat(270));
  await verify("fresh");
  await write("\x1b[3J");
  assert.ok((await verify("fresh")).scannedLines <= 8);
  await write("old-tag\r\n".repeat(270));
  assert.ok((await verify("old-tag")).matches.length > 0);
  terminal.reset();
  await write("new-tag\r\n".repeat(270));
  assert.equal((await verify("old-tag")).matches.length, 0);
});

test("createLatestSearchRunner cancels every earlier run", () => {
  const runner = createLatestSearchRunner();
  const first = runner.begin();
  const second = runner.begin();
  assert.equal(first.isCancelled(), true);
  assert.equal(second.isCancelled(), false);
  runner.cancel();
  assert.equal(second.isCancelled(), true);
});

test("groupTerminalSearchMatches groups by source order and attaches command blocks", () => {
  const blocks = [
    { command: "  pnpm   test ", startRow: 0, endRow: 4 },
    { command: "git status", startRow: 5, endRow: 8 },
  ];
  const groups = groupTerminalSearchMatches(
    [
      { sessionId: "b", row: 1, start: 0, end: 1, text: "b" },
      { sessionId: "a", row: 6, start: 0, end: 1, text: "a6" },
      { sessionId: "a", row: 2, start: 0, end: 1, text: "a2" },
      { sessionId: "a", row: 20, start: 0, end: 1, text: "a20" },
    ],
    [{ sessionId: "a", blocks }, { sessionId: "b" }],
  );
  assert.deepEqual(groups.map((g) => g.sessionId), ["a", "b"]);
  assert.deepEqual(groups[0].matches.map((m) => [m.row, m.command]), [[6, "git status"], [2, "pnpm test"], [20, null]]);
  assert.equal(groups[1].matches[0].command, null);
});

test("buildTerminalSearchSnippet trims around the match", () => {
  const text = `${"a".repeat(100)}NEEDLE${"b".repeat(100)}`;
  const snippet = buildTerminalSearchSnippet(text, { start: 100, end: 106 }, 5);
  assert.deepEqual(snippet, { before: "…aaaaa", match: "NEEDLE", after: "bbbbb…" });
  assert.deepEqual(buildTerminalSearchSnippet("  ok done", { start: 2, end: 4 }), { before: "", match: "ok", after: " done" });
});

test("stringOffsetToCellColumn accounts for wide glyphs", () => {
  // "中x" occupies cells [中][spacer][x]
  const cells = [{ chars: "中", width: 2 }, { chars: "", width: 0 }, { chars: "x", width: 1 }];
  const getCell = (column) => cells[column];
  assert.equal(stringOffsetToCellColumn(3, getCell, 0), 0);
  assert.equal(stringOffsetToCellColumn(3, getCell, 1), 2);
  assert.equal(stringOffsetToCellColumn(3, getCell, 2), 3);
});

test("10 sessions × 10k lines produce first results well under 100 ms", async () => {
  const compiled = compileTerminalSearch("needle", { regex: false, caseSensitive: false });
  assert.ok(compiled.ok);
  const sources = Array.from({ length: 10 }, (_, s) => {
    const lines = Array.from({ length: 10_000 }, (_, i) =>
      i % 997 === 0 ? `line ${i} with a needle inside session ${s}` : `ordinary output line ${i} of session ${s} ${"-".repeat(40)}`);
    return source(`s${s}`, lines);
  });
  const started = performance.now();
  let firstAt = null;
  const outcome = await searchTerminalSources(sources, compiled.find, {
    onProgress: (snapshot) => {
      if (firstAt === null && snapshot.matches.length > 0) firstAt = performance.now() - started;
    },
  });
  assert.equal(outcome.done, true);
  assert.equal(outcome.scannedLines, 100_000);
  assert.equal(outcome.matches.length, 110);
  assert.ok(firstAt !== null && firstAt < 100, `first results took ${firstAt} ms`);
});
