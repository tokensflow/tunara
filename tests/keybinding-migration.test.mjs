import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_KEYBINDINGS,
  KEYBINDING_ACTIONS,
  checkRecordedShortcut,
  defaultKeybindingsForPlatform,
  portableKeybinding,
  sanitizeKeybindings,
} from "../src/modules/config/keybindings.ts";

test("sanitizeKeybindings migrates the legacy attention chord and drops deleted ids", () => {
  const sanitized = sanitizeKeybindings({
    focus_latest_attention: "Mod+Shift+U",
    new_terminal_alt: "Mod+N",
    cycle_next_session: "Mod+Tab",
    cycle_prev_session: "Mod+Shift+Tab",
    navigate_prev_block: "Mod+Shift+ArrowUp",
    navigate_next_block: "Mod+Shift+ArrowDown",
    close_session: "Alt+Q",
  });

  assert.equal(sanitized.focusLatestAttention, "Mod+Enter");
  assert.equal(sanitized.closeSession, "Alt+Q");
  assert.equal("newTerminalAlt" in sanitized, false);
  assert.equal("cycleNextSession" in sanitized, false);
  assert.equal("cyclePrevSession" in sanitized, false);
  assert.equal("navigatePrevBlock" in sanitized, false);
  assert.equal("navigateNextBlock" in sanitized, false);
  assert.deepEqual(
    Object.keys(sanitized).sort(),
    [...KEYBINDING_ACTIONS].sort(),
  );
});

test("camelCase legacy attention chord also migrates", () => {
  const sanitized = sanitizeKeybindings({
    focusLatestAttention: "Mod+Shift+U",
  });
  assert.equal(sanitized.focusLatestAttention, DEFAULT_KEYBINDINGS.focusLatestAttention);
});

test("a custom attention chord other than Mod+Shift+U is kept", () => {
  const sanitized = sanitizeKeybindings({
    focus_latest_attention: "Mod+Shift+A",
  });
  assert.equal(sanitized.focusLatestAttention, "Mod+Shift+A");
});

test("recorded shortcuts need a modifier, must be free, and keep terminal input safe", () => {
  const mac = defaultKeybindingsForPlatform("macos");
  assert.deepEqual(checkRecordedShortcut(mac, "newTerminal", "Cmd+Shift+N", "macos"), { ok: true });
  assert.deepEqual(checkRecordedShortcut(mac, "newTerminal", "Shift+N", "macos"), { ok: false, reason: "needs-modifier" });
  assert.deepEqual(checkRecordedShortcut(mac, "newTerminal", "F5", "macos"), { ok: true });
  // Cmd+K is the command palette on macOS (Mod resolves to Cmd there).
  assert.deepEqual(checkRecordedShortcut(mac, "newTerminal", "Cmd+K", "macos"), { ok: false, reason: "conflict", conflictWith: "commandPalette" });
  // Rebinding an action to its own chord is not a conflict.
  assert.deepEqual(checkRecordedShortcut(mac, "commandPalette", "Cmd+K", "macos"), { ok: true });
  // Ctrl+R is shell history search; a terminal-scoped action may not take it.
  assert.deepEqual(checkRecordedShortcut(mac, "safePaste", "Ctrl+R", "macos"), { ok: false, reason: "terminal-risk" });
});

test("recorded chords are stored with the portable Mod modifier", () => {
  assert.equal(portableKeybinding("Cmd+Shift+N", "macos"), "Mod+Shift+N");
  assert.equal(portableKeybinding("Ctrl+Shift+N", "linux"), "Mod+Shift+N");
  // macOS Ctrl is not the primary modifier and stays explicit.
  assert.equal(portableKeybinding("Ctrl+Alt+T", "macos"), "Ctrl+Alt+T");
});
