import { expect, terminalSessionIds, test } from "./fixtures";

type SavedWorkspace = {
  sessions: { sshOffline?: boolean }[];
  terminals: Record<string, { serialized: string; safeHistory?: string }>;
};

test("disconnected SSH restores inert history until explicit reconnect", async ({ page, backend }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Connect SSH" }).click();
  const dialog = page.locator('[role="dialog"][aria-labelledby="ssh-connect-title"]');
  await dialog.locator("#ssh-connect-host").fill("deploy@example.test");
  await dialog.getByRole("button", { name: "Advanced", exact: true }).click();
  await dialog.locator("#ssh-post-connect-command").fill("echo startup-ready");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await expect.poll(() => backend.ptyWrites()).toBe("echo startup-ready\r");
  const [id] = await terminalSessionIds(page);
  const [pty] = await backend.openPtyIds();
  await backend.emitPtyOutput(pty, "\r\nprevious-output\r\n");
  await page.evaluate((pty) => window.__TUNARA_E2E__!.disconnectPty(pty), pty);
  await expect.poll(() => page.evaluate((id) => {
    const saved = window.__TUNARA_E2E__!.state.store.get("workspaceSnapshot") as SavedWorkspace | undefined;
    return saved?.sessions[0]?.sshOffline && saved.terminals[id]?.safeHistory?.includes("previous-output");
  }, id)).toBe(true);
  await page.evaluate((id) => {
    const saved = structuredClone(window.__TUNARA_E2E__!.state.store.get("workspaceSnapshot")) as SavedWorkspace;
    saved.terminals[id].serialized = "raw-serialized-must-not-render";
    sessionStorage.setItem("e2e.workspaceSnapshot", JSON.stringify(saved));
  }, id);
  await page.reload();

  const rows = page.locator(".xterm-rows");
  await expect(rows).toContainText("previous-output");
  await expect(rows).not.toContainText("raw-serialized-must-not-render");
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("offline-input");
  const reconnect = page.getByRole("button", { name: "Reconnect", exact: true });
  await expect(reconnect).toBeVisible();
  for (const command of ["pty_open", "ssh_open_v2", "pty_write"]) {
    expect(await backend.callCount(command)).toBe(0);
  }
  await reconnect.click();
  await expect.poll(() => backend.ptyWrites()).toBe("echo startup-ready\r");
  await expect(rows).toContainText("previous-output");
  expect(await terminalSessionIds(page)).toEqual([id]);
  expect(await backend.callCount("ssh_open_v2")).toBe(1);
});
