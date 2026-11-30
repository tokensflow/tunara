import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { parseMarkdownDocument, splitGfmTableRow } from "../src/modules/editor/markdown-reader.ts";
import { parseNotebook } from "../src/modules/editor/notebook.ts";
import { parseDelimitedTable } from "../src/modules/editor/tabular-preview.ts";
import { deriveRemoteGitState, snapshotMatches } from "../src/modules/git/remote-git-state.ts";
import { compileTerminalSearch, stringOffsetToCellColumn } from "../src/modules/terminal/lib/cross-session-search.ts";
import { findTerminalDirectoryLinkMatches, findTerminalFileLinkMatches } from "../src/modules/terminal/lib/terminal-file-link-parser.ts";
import { normalizeTerminalHyperlink } from "../src/modules/terminal/lib/terminal-hyperlinks.ts";
import { buildMiniDiffRows, collectHunkTexts, filterRowsByQuery } from "../src/ui/lib/diff-parse.ts";

const runs = { seed: 0xa277, numRuns: 150 };
const plain = fc.string({ unit: "grapheme", maxLength: 20 });
const slashCount = fc.integer({ min: 0, max: 16 });
const markdownCell = fc.array(fc.constantFrom("a", "文", "💡", " ", "|", "\\"), { maxLength: 16 })
  .map((parts) => "x" + parts.join("") + "y");
const encodeCell = (cell) => cell.replace(/[\\|]/g, "\\$&");

test("GFM tables preserve generated cells, alignment and width at escaped pipe boundaries", () => {
  const alignments = fc.constantFrom(
    { marker: "---", alignment: null },
    { marker: ":---", alignment: "left" },
    { marker: "---:", alignment: "right" },
    { marker: ":---:", alignment: "center" },
  );
  const column = fc.record({ header: markdownCell, body: markdownCell, delimiter: alignments });
  fc.assert(fc.property(fc.array(column, { minLength: 1, maxLength: 8 }), slashCount, (columns, slashes) => {
    const header = columns.map(({ header }) => header);
    const body = columns.map(({ body }) => body);
    header[header.length - 1] += "\\".repeat(slashes);
    body[body.length - 1] += "\\";
    const row = (cells) => "| " + cells.join(" | ") + "|";
    const parsed = parseMarkdownDocument([
      row(header.map(encodeCell)),
      row(columns.map(({ delimiter }) => delimiter.marker)),
      row(body.map(encodeCell)),
    ].join("\n"));
    assert.equal(parsed.blocks.length, 1);
    assert.equal(parsed.blocks[0].type, "table");
    assert.deepEqual(parsed.blocks[0].header, header);
    assert.deepEqual(parsed.blocks[0].rows, [body]);
    assert.deepEqual(parsed.blocks[0].alignments, columns.map(({ delimiter }) => delimiter.alignment));
  }), runs);
});

test("GFM closing pipes distinguish even and odd escape parity", () => {
  fc.assert(fc.property(markdownCell, slashCount, (text, pairs) => {
    const prefix = "| " + encodeCell(text) + "\\".repeat(2 * pairs);
    assert.deepEqual(splitGfmTableRow(prefix + "|"), [text + "\\".repeat(pairs)]);
    assert.deepEqual(splitGfmTableRow(prefix + "\\|"), [text + "\\".repeat(pairs) + "|"]);
  }), runs);
});

test("Markdown headings retain TOC order and unique anchors despite slug collisions", () => {
  const heading = fc.record({
    level: fc.integer({ min: 1, max: 6 }),
    text: fc.constantFrom("Topic", "topic", "**Topic**", "Topic-2", "你好", "🙂", "!!!"),
  });
  fc.assert(fc.property(fc.array(heading, { minLength: 1, maxLength: 40 }), (headings) => {
    const source = headings.map(({ level, text }) => "#".repeat(level) + " " + text).join("\n");
    const { blocks, toc } = parseMarkdownDocument(source);
    assert.deepEqual(blocks.map(({ type }) => type), headings.map(() => "heading"));
    assert.deepEqual(toc.map(({ level }) => level), headings.map(({ level }) => level));
    assert.deepEqual(toc.map(({ id }) => id), blocks.map(({ id }) => id));
    assert.equal(new Set(toc.map(({ id }) => id)).size, toc.length);
    assert.equal(new Set(blocks.map(({ key }) => key)).size, blocks.length);
  }), runs);
});

test("CSV and TSV round trip quoted fields, including embedded delimiters and newlines", () => {
  const field = fc.array(fc.oneof(plain, fc.constantFrom(",", "\t", '"', "\r", "\n", "\r\n")), { maxLength: 6 })
    .map((parts) => parts.join("").slice(0, 120));
  const table = fc.integer({ min: 1, max: 6 }).chain((width) =>
    fc.array(fc.array(field, { minLength: width, maxLength: width }), { minLength: 1, maxLength: 12 }));
  fc.assert(fc.property(table, fc.constantFrom("csv", "tsv"), fc.constantFrom("\n", "\r\n", "\r"), (rows, kind, eol) => {
    const columns = rows[0].map((_, i) => "field-" + i);
    const encode = (value) => '"' + value.replaceAll('"', '""') + '"';
    const separator = kind === "csv" ? "," : "\t";
    const content = [columns, ...rows].map((row) => row.map(encode).join(separator)).join(eol);
    const expected = {
      kind, columns, rows, rowCount: rows.length, columnCount: columns.length, truncated: false,
    };
    assert.deepEqual(parseDelimitedTable(content, kind), expected);
    assert.deepEqual(parseDelimitedTable(content + eol, kind), expected);
    assert.equal(parseDelimitedTable(content + eol + '"unfinished', kind), null);
  }), runs);
});

test("CSV preserves a final empty quoted row without a newline", () => {
  assert.deepEqual(parseDelimitedTable('name\n""', "csv"), {
    kind: "csv", columns: ["name"], rows: [[""]], rowCount: 1, columnCount: 1, truncated: false,
  });
});

test("CSV preview caps visible rows and columns without losing full dimensions", () => {
  fc.assert(fc.property(fc.integer({ min: 38, max: 43 }), fc.integer({ min: 198, max: 203 }), (width, height) => {
    const columns = Array.from({ length: width }, (_, i) => "h" + i);
    const row = columns.map((_, i) => String(i));
    const content = [columns.join(","), ...Array(height).fill(row.join(","))].join("\n");
    const preview = parseDelimitedTable(content, "csv");
    assert.deepEqual(preview, {
      kind: "csv",
      columns: columns.slice(0, 40),
      rows: Array(Math.min(200, height)).fill(row.slice(0, 40)),
      rowCount: height,
      columnCount: width,
      truncated: height > 200 || width > 40,
    });
  }), { ...runs, numRuns: 60 });
});

test("notebook string and chunked sources are equivalent and rich-only outputs remain inert", () => {
  const chunk = fc.array(fc.constantFrom("code", "\n", "文", "💡", "<p>"), { maxLength: 12 });
  const cell = fc.record({
    cell_type: fc.constantFrom("markdown", "raw", "code"),
    source: chunk,
    execution_count: fc.option(fc.nat(), { nil: null }),
  });
  fc.assert(fc.property(fc.array(cell, { minLength: 1, maxLength: 12 }), chunk, (cells, stream) => {
    const enriched = cells.map((entry) => ({
      ...entry,
      outputs: [
        { output_type: "stream", text: ["\x1b[31m", ...stream, "\x1b[0m"] },
        { output_type: "display_data", data: { "text/html": "<b>rich-only</b>" } },
        { output_type: "unsupported" },
      ],
    }));
    const parse = (entries) => parseNotebook(JSON.stringify({ nbformat: 4, cells: entries }));
    assert.deepEqual(parse(enriched), parse(enriched.map((entry) => ({ ...entry, source: entry.source.join("") }))));
    assert.deepEqual(parse([...enriched, { cell_type: "unknown", source: stream }, null]), {
      ok: true,
      notebook: {
        nbformat: 4,
        language: null,
        cells: cells.map(({ cell_type, source, execution_count }) => ({
          kind: cell_type,
          source: source.join(""),
          ...(cell_type === "code" ? {
            executionCount: execution_count,
            outputs: [{ kind: "text", text: stream.join("") }, { kind: "omitted" }],
          } : {}),
        })),
      },
    });
  }), runs);
});

test("terminal URL normalization accepts only canonical HTTP(S) URLs", () => {
  fc.assert(fc.property(plain, fc.boolean(), (suffix, secure) => {
    const path = encodeURIComponent(suffix.toWellFormed());
    const allowed = (secure ? "hTtPs" : "HtTp") + "://Example.TEST/path/" + path;
    const canonical = new URL(allowed).href;
    assert.equal(normalizeTerminalHyperlink(allowed), canonical);
    assert.equal(normalizeTerminalHyperlink(canonical), canonical);
    for (const scheme of ["javascript:", "jAvA\tsCrIpT:", "data:", "file:", "vbscript:", "blob:"]) {
      assert.equal(normalizeTerminalHyperlink(" \n" + scheme + "//example.test/" + path), null);
    }
  }), runs);
});

const terminalGlyph = fc.constantFrom(
  { chars: "", width: 1 },
  { chars: "文", width: 2 },
  { chars: "💡", width: 2 },
  { chars: "e\u0301", width: 1 },
  { chars: "İ", width: 1 },
  { chars: "👩‍💻", width: 2 },
);

test("terminal search maps case-folded UTF-16 spans back to the original text and cell columns", () => {
  fc.assert(fc.property(fc.array(terminalGlyph, { minLength: 1, maxLength: 20 }), fc.boolean(), (glyphs, regex) => {
    const prefix = glyphs.map(({ chars }) => chars || " ").join("");
    const line = prefix + "Marker文" + prefix;
    const search = compileTerminalSearch("marker文", { caseSensitive: false, regex });
    assert.equal(search.ok, true);
    const match = search.find(line);
    assert.deepEqual(match, { start: prefix.length, end: prefix.length + "Marker文".length });
    assert.equal(line.slice(match.start, match.end), "Marker文");

    const cells = glyphs.flatMap((glyph) => glyph.width === 1 ? [glyph] : [glyph, { chars: "", width: 0 }]);
    const cellByOffset = glyphs.flatMap(({ chars }, glyphIndex) => {
      const column = glyphs.slice(0, glyphIndex).reduce((sum, glyph) => sum + glyph.width, 0);
      return Array(chars.length || 1).fill(column);
    });
    const markerColumn = cells.length;
    cells.push({ chars: "M", width: 1 });
    assert.deepEqual(
      cellByOffset.map((_, offset) => stringOffsetToCellColumn(cells.length, (col) => cells[col], offset)),
      cellByOffset,
    );
    assert.equal(stringOffsetToCellColumn(cells.length, (col) => cells[col], match.start), markerColumn);
  }), runs);
});

test("case-insensitive terminal literals agree with a naive UTF-16 reference", () => {
  const ascii = fc.constantFrom("a", "A", "s", "K", "i", "X", " ", ".", "*", "[", "]", "\\", "^", "\n");
  const mixed = fc.oneof(ascii, fc.constantFrom("İ", "ß", "ẞ", "Σ", "σ", "ς", "K", "\u0307", "💡", "\ud83d", "\udca1"));
  for (const unit of [ascii, mixed]) {
    const text = fc.string({ unit, maxLength: 30 });
    const needle = fc.string({ unit, minLength: 1, maxLength: 6 });
    fc.assert(fc.property(text, needle, text, (prefix, query, suffix) => {
      const sample = prefix + query + suffix;
      const search = compileTerminalSearch(query, { caseSensitive: false, regex: false });
      assert.ok(search.ok);
      for (const line of [prefix, sample, sample.toUpperCase()]) {
        const offsets = [];
        let sourceOffset = 0;
        for (const char of line) {
          const length = char.toLowerCase().length;
          for (let i = 0; i < length; i++) {
            offsets.push(length === char.length
              ? [sourceOffset + i, sourceOffset + i + 1]
              : [sourceOffset, sourceOffset + char.length]);
          }
          sourceOffset += char.length;
        }
        const loweredQuery = query.toLowerCase();
        const index = line.toLowerCase().indexOf(loweredQuery);
        const expected = index === -1 ? null : {
          start: offsets[index][0],
          end: offsets[index + loweredQuery.length - 1][1],
        };
        assert.deepEqual(search.find(line), expected, JSON.stringify({ line, query }));
      }
    }), runs);
  }
});

test("terminal file and directory link ranges are disjoint UTF-16 slices", () => {
  const piece = fc.string({ unit: fc.constantFrom("a", "b", "Q", "0", "_", "-"), minLength: 1, maxLength: 12 });
  fc.assert(fc.property(fc.array(terminalGlyph, { minLength: 1, maxLength: 8 }), piece, fc.integer({ min: 1, max: 999 }), fc.integer({ min: 1, max: 99 }), (glyphs, stem, line, column) => {
    const prefix = glyphs.map(({ chars }) => chars || " ").join("") + " ";
    const rawPath = "./src/" + stem + ".ts";
    const location = rawPath + ":" + line + ":" + column;
    const directory = "/var/with space/" + stem;
    const input = prefix + "(" + location + ') "' + directory + '" https://example.test/path/';
    const startIndex = prefix.length + 1;
    const [file] = findTerminalFileLinkMatches(input);
    assert.deepEqual(findTerminalFileLinkMatches(input), [{
      text: location, rawPath, line, column, startIndex, endIndex: startIndex + location.length,
    }]);
    const dirStart = file.endIndex + ') "'.length;
    assert.deepEqual(findTerminalDirectoryLinkMatches(input), [{
      text: directory, rawPath: directory, startIndex: dirStart, endIndex: dirStart + directory.length,
    }]);
    assert.equal(input.slice(file.startIndex, file.endIndex), location);
  }), runs);
});

test("git diff rows distinguish file headers from identical-looking hunk lines", () => {
  const text = fc.array(fc.constantFrom("a", "💡", "文", "+", "-", " "), { maxLength: 12 }).map((parts) => parts.join(""));
  const changes = fc.record({
    context: fc.array(text, { maxLength: 5 }),
    old: fc.array(text, { minLength: 1, maxLength: 5 }),
    fresh: fc.array(text, { minLength: 1, maxLength: 5 }),
  });
  fc.assert(fc.property(fc.array(changes, { minLength: 1, maxLength: 6 }), (hunks) => {
    const encoded = hunks.map(({ context, old, fresh }, i) => [
      "@@ -" + (i * 10 + 1) + "," + (context.length + old.length) + " +" + (i * 10 + 1) + "," + (context.length + fresh.length) + " @@",
      ...context.map((line) => " " + line),
      ...old.map((line) => "---" + line),
      ...fresh.map((line) => "+++" + line),
    ]);
    const prelude = ["diff --git a/x b/x", "--- a/x", "+++ b/x"];
    const lines = [...prelude, ...encoded.flat()];
    const rows = buildMiniDiffRows(lines.join("\n"));
    assert.deepEqual(rows.map(({ line }) => line), lines);
    assert.equal(new Set(rows.map(({ key }) => key)).size, rows.length);
    assert.ok(rows.slice(0, prelude.length).every(({ isAdd, isDel, isHunk }) => !isAdd && !isDel && !isHunk));
    assert.deepEqual(rows.filter(({ isAdd }) => isAdd).map(({ line }) => line), hunks.flatMap(({ fresh }) => fresh.map((line) => "+++" + line)));
    assert.deepEqual(rows.filter(({ isDel }) => isDel).map(({ line }) => line), hunks.flatMap(({ old }) => old.map((line) => "---" + line)));
    assert.deepEqual(collectHunkTexts(rows), encoded.map((hunk) => hunk.join("\n")));
    assert.deepEqual(filterRowsByQuery(rows, " A/X ").map(({ line }) => line), prelude.slice(0, 2));
  }), runs);
});

test("remote git UI rejects every single-field mismatch, independently of repo state", () => {
  const identity = fc.record({
    requestId: plain,
    generation: fc.nat(),
    binding: fc.record({ logicalSessionId: plain, physicalPtyId: fc.nat(), transportGeneration: plain }),
  });
  const state = fc.constantFrom(
    { fields: { repo: { status: { branch: "main", files: [] } } }, expected: "repo" },
    { fields: { error: { kind: "notRepository" } }, expected: "notGit" },
    { fields: { error: { kind: "timeout" } }, expected: "unknown" },
  );
  fc.assert(fc.property(identity, state, ({ requestId, generation, binding }, { fields, expected }) => {
    const snapshot = { requestId, generation, binding, ...fields };
    assert.equal(deriveRemoteGitState(snapshot), expected);
    assert.equal(snapshotMatches(snapshot, requestId, generation, { ...binding }), true);
    assert.equal(snapshotMatches(snapshot, requestId + "x", generation, binding), false);
    assert.equal(snapshotMatches(snapshot, requestId, generation + 1, binding), false);
    assert.equal(snapshotMatches(snapshot, requestId, generation, { ...binding, logicalSessionId: binding.logicalSessionId + "x" }), false);
    assert.equal(snapshotMatches(snapshot, requestId, generation, { ...binding, physicalPtyId: binding.physicalPtyId + 1 }), false);
    assert.equal(snapshotMatches(snapshot, requestId, generation, { ...binding, transportGeneration: binding.transportGeneration + "x" }), false);
  }), runs);
});
