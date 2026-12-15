import { expect, focusedTerminalSessionId, openLocalTerminal, terminalSessionIds, test } from "./fixtures";

test("a maximized split follows the reader and returns to its terminal", async ({ page }) => {
  // Wide enough for two terminals, the reader and the 377px Inspector to stay docked.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.evaluate(() => {
    const original = window.__TAURI_INTERNALS__.invoke as (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    window.__TAURI_INTERNALS__.invoke = async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "fs_resolve_dir") return "/home/e2e";
      if (cmd === "fs_read_dir") return ["README.md", "notes.md"].map(name => ({ name, kind: "file", size: 7, mtime: 0 }));
      if (cmd === "fs_read_file") return { kind: "text", content: "# Atlas", size: 7, fingerprint: "a".repeat(64) };
      return original(cmd, args);
    };
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Local terminal").click();
  await button("Toggle sidebar").click();
  await button("Split left/right").click();
  await button("Maximize active split pane").click();
  const pane = page.locator("[data-terminal-session-id]:visible");
  const id = await pane.getAttribute("data-terminal-session-id");
  const reader = page.getByLabel("Reading pane", { exact: true });
  for (const name of ["README.md", "notes.md"]) {
    await page.getByRole("treeitem", { name, exact: true }).press("Enter");
    await expect(reader).toBeVisible();
    await expect(reader).toContainText(name);
    await expect(pane).toHaveCount(0);
  }
  await reader.getByRole("button", { name: "Close", exact: true }).click();
  await expect(pane).toHaveAttribute("data-terminal-session-id", id!);
  await button("Restore split layout").click();
  await expect(pane).toHaveCount(2);
});

test("a hidden sidebar keeps disconnected terminals reachable and counts them per host", async ({ page, backend }) => {
  await page.goto("/");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("staging").click();
  await button("Toggle sidebar").click();
  await expect.poll(async () => (await terminalSessionIds(page)).length).toBe(1);
  const [first] = await terminalSessionIds(page);
  await button("Split left/right").click();
  await expect.poll(async () => (await terminalSessionIds(page)).length).toBe(2);
  const second = (await terminalSessionIds(page)).find((id) => id !== first);
  await button("Split top/bottom").click();
  await expect.poll(async () => (await backend.openPtyIds()).length).toBe(3);
  await expect(page.locator(".titlebar-attention")).toHaveCount(0);
  await page.evaluate(() => {
    const api = window.__TUNARA_E2E__!;
    api.openPtyIds().slice(0, 2).forEach(id => api.disconnectPty(id));
  });
  await button("Needs you · 2").click();
  await expect.poll(() => focusedTerminalSessionId(page)).toBe(first);
  await button("New…").click();
  await page.getByRole("menuitem", { name: "SSH hosts" }).click();
  await button("Online").click();
  await button("View staging host details").click();
  await expect(page.getByText("1 online · 2 pending", { exact: true })).toHaveCount(2);
  await page.locator(".ssh-host-session-item").filter({ hasText: "e2e 2" }).click();
  await expect.poll(() => focusedTerminalSessionId(page)).toBe(second);
  expect(await backend.callCount("ssh_open_v2")).toBe(3);
});

test("the hidden-sidebar badge and shortcut follow a blocked HerdR terminal", async ({ page, backend }) => {
  await openLocalTerminal(page, backend);
  await page.evaluate(() => {
    const original = window.__TAURI_INTERNALS__.invoke as (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    window.__TAURI_INTERNALS__.invoke = async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "multiplexer_status") return { kind: "herdr", panes: [{ paneId: "p", agent: "claude", agentStatus: "blocked" }] };
      return original(cmd, args);
    };
  });
  const [pty] = await backend.openPtyIds();
  const [herdr] = await terminalSessionIds(page);
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await page.getByRole("button", { name: "Split left/right" }).click();
  await backend.emitPtyOutput(pty, "\x1b]133;C;herdr\x07");
  await expect(page.getByRole("button", { name: "Needs you · 1" })).toBeVisible();
  await page.keyboard.press("Meta+Enter");
  await expect.poll(() => focusedTerminalSessionId(page)).toBe(herdr);
  await backend.emitPtyOutput(pty, "\x1b]133;D;0\x07");
  await expect(page.locator(".titlebar-attention")).toHaveCount(0);
});

test("short inspector keeps the forwarding heading and submit button visible while scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 550 });
  await page.goto("/");
  await page.evaluate(() => {
    const original = window.__TAURI_INTERNALS__.invoke as (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    window.__TAURI_INTERNALS__.invoke = async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd.endsWith("_forward_list")) return [];
      return original(cmd, args);
    };
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("staging").click();
  await button("Toggle sidebar").click();
  if (await button("Show inspector").isVisible()) await button("Show inspector").click();
  await button("More inspector tools").click();
  await page.getByText("Forwarding", { exact: true }).click();
  const submit = button("Start forwarding");
  await expect(submit).toBeInViewport({ ratio: 1 });
  await submit.click();
  await expect(page.locator(".forwarding-form [aria-invalid=true]")).toHaveCount(2);
  await page.locator(".forwarding-panel-div-2").evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(page.locator("#forwarding-title")).toBeInViewport({ ratio: 1 });
  await expect(submit).toBeInViewport({ ratio: 1 });
});

test("hidden sidebar stops loading hosts while the titlebar still opens SSH hosts", async ({ page, backend }) => {
  await openLocalTerminal(page, backend);
  const toggle = page.getByRole("button", { name: "Toggle sidebar" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  const loads = await backend.callCount("ssh_hosts_load");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  expect(await backend.callCount("ssh_hosts_load")).toBe(loads);
  await page.getByRole("button", { name: "New…", exact: true }).click();
  await page.getByRole("menuitem", { name: "SSH hosts" }).click();
  await expect(page.getByRole("button", { name: "View staging host details" })).toBeVisible();
  expect(await backend.callCount("ssh_hosts_load")).toBe(loads + 1);
  expect(await backend.callCount("ssh_open_v2")).toBe(0);
  await toggle.click();
  await expect(page.locator(".sidebar-host-row")).toBeVisible();
});

test("expanded SSH hosts preserve session browsing in a short window", async ({ page, backend }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await openLocalTerminal(page, backend);
  await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke as (command: string, args?: Record<string, unknown>) => Promise<unknown>;
    for (let index = 0; index < 8; index++) {
      await invoke("ssh_hosts_save", { profile: {
        id: `layout-${index}`, label: `Host ${index}`, host: `host-${index}.example.test`,
        port: 22, user: "deploy", auth_method: "agent", identity_file: "",
      } });
    }
    window.dispatchEvent(new Event("focus"));
  });
  const hosts = page.locator(".sidebar-hosts-section");
  const toggle = hosts.locator(".sidebar-hosts-button");
  await expect(toggle).toContainText("9");
  await toggle.click();
  await expect(hosts.locator(".sidebar-host-row")).toHaveCount(8);
  const sessions = page.locator(".sidebar-session-list");
  expect((await sessions.boundingBox())!.height).toBeGreaterThan(120);
  const list = hosts.locator(".sidebar-hosts-div");
  expect(await list.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  const lastHost = hosts.locator(".sidebar-host-row").last();
  await lastHost.focus();
  await expect(lastHost).toBeFocused();
  const rowBounds = (await lastHost.boundingBox())!;
  const listBounds = (await list.boundingBox())!;
  expect(rowBounds.y + rowBounds.height).toBeLessThanOrEqual(listBounds.y + listBounds.height + 1);
  await toggle.click();
  expect((await sessions.boundingBox())!.height).toBeGreaterThan(250);
});
