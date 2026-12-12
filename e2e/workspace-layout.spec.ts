import { expect, openLocalTerminal, test } from "./fixtures";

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
