import { expect, test } from "./fixtures";

test("a 330px SSH trail keeps the host root and every visible ancestor clickable", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Connect SSH" }).click();
  const dialog = page.locator('[role="dialog"][aria-labelledby="ssh-connect-title"]');
  await dialog.locator("#ssh-connect-host").fill("deploy@example.test");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByRole("tab", { name: "Files", exact: true }).click();
  const resize = page.getByRole("separator", { name: /Resize inspector/ });
  await resize.press("Enter");
  const handle = (await resize.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 - 10, handle.y + handle.height / 2);
  await page.mouse.up();
  await expect(resize).toHaveAttribute("aria-valuenow", "330");
  const nav = page.getByRole("navigation", { name: "Directory" });
  for (const path of ["/opt/a/release", "/srv/apps/releases/current/web"]) {
    await nav.hover();
    await nav.getByRole("button", { name: "Edit path" }).click();
    const address = nav.getByRole("textbox", { name: "Directory path" });
    await address.fill(path);
    await address.press("Enter");
    const breadcrumbs = nav.locator(".explorer-breadcrumbs");
    const buttons = breadcrumbs.getByRole("button");
    const bounds = (await breadcrumbs.boundingBox())!;
    for (const button of await buttons.all()) {
      const rect = (await button.boundingBox())!;
      expect(rect.width).toBeGreaterThanOrEqual(24);
      expect(rect.x).toBeGreaterThanOrEqual(bounds.x);
      expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.x + bounds.width + 0.5);
      if (await button.isEnabled()) {
        expect(await button.evaluate((el) => {
          const { left, top, width, height } = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        })).toBe(true);
      }
    }
    // The trail starts at "/"; the host lives in the root crumb's tooltip.
    await nav.locator(".explorer-breadcrumb button").first().click();
    await expect(breadcrumbs).toHaveAttribute("title", "/");
  }
});

test("SSH Files keeps favorites and file upload one click away and reveals selection on demand", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const internals = window.__TAURI_INTERNALS__ as typeof window.__TAURI_INTERNALS__ & {
      invoke: (command: string, args?: { path?: string }) => Promise<unknown>;
    };
    const invoke = internals.invoke.bind(internals);
    internals.invoke = (command, args) => {
      if (command === "ssh_fs_read_dir" && args?.path === "/home/e2e") {
        return Promise.resolve([
          { name: "compose.yaml", kind: "file", size: 1024, mtime: 0 },
          { name: "deploy.sh", kind: "file", size: 1024, mtime: 0 },
        ]);
      }
      return invoke(command, args);
    };
  });

  await page.getByRole("button", { name: "Connect SSH" }).click();
  const dialog = page.locator('[role="dialog"][aria-labelledby="ssh-connect-title"]');
  await dialog.locator("#ssh-connect-host").fill("deploy@example.test");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByRole("tab", { name: "Files", exact: true }).click();

  const toolbar = page.getByRole("toolbar", { name: "Remote file tools" });
  // File actions share the Inspector's single "···" menu.
  const more = page.getByRole("button", { name: "More inspector tools", exact: true });
  const favorites = toolbar.getByRole("button", { name: "Favorite and recent directories" });
  const item = page.getByRole("treeitem", { name: "compose.yaml" });
  const checkbox = item.getByRole("checkbox", { name: "Select compose.yaml for download" });
  const selectAll = page.getByRole("checkbox", { name: "Select all downloadable files" });
  const menu = page.getByRole("menu");

  await expect(item).toBeVisible();
  await expect(checkbox).toHaveCount(0);
  await expect(selectAll).toHaveCount(0);
  await expect(toolbar.getByRole("button", { name: "Upload file…" })).toBeEnabled();
  await expect(toolbar.getByRole("button")).toHaveCount(4);
  await expect(toolbar.getByRole("button", { name: "Follow terminal directory" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("navigation", { name: "Directory" }).locator('.explorer-breadcrumb button[title^="deploy@example.test · "]')).toBeVisible();

  const searchToggle = toolbar.getByRole("button", { name: "Show file search" });
  const search = page.getByRole("search", { name: "Search files" });
  await expect(search).toHaveCount(0);
  await searchToggle.press("Enter");
  const searchInput = search.getByRole("textbox", { name: "Search this folder" });
  await expect(searchInput).toBeFocused();
  const transfersTab = page.getByRole("tab", { name: "Transfers", exact: true });
  await transfersTab.click();
  await transfersTab.press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "Files", exact: true })).toBeFocused();
  await expect(searchInput).toBeVisible();
  await searchInput.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(searchToggle).toBeFocused();

  await more.click();
  await expect(menu.getByRole("menuitem", { name: "Go to filesystem root" })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "Go to home directory" })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "Upload folder…" })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "Download selected files (0)" })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "Favorite this directory" }).click();

  await favorites.click();
  await expect(menu.getByRole("menuitem", { name: "/home/e2e" }).first()).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(favorites).toBeFocused();

  await more.click();
  await menu.getByRole("menuitem", { name: "Select files" }).click();
  await expect(checkbox).not.toBeChecked();
  await expect(selectAll).toBeVisible();
  await selectAll.check();

  await more.click();
  await expect(menu.getByRole("menuitem", { name: "Download selected files (2)" })).toBeEnabled();
  await menu.getByRole("menuitem", { name: "Exit selection" }).click();
  await expect(checkbox).toHaveCount(0);
  await expect(selectAll).toHaveCount(0);

  await item.press("Space");
  await expect(checkbox).toBeChecked();
  await item.press("Shift+F10");
  await expect(menu.getByRole("menuitem", { name: "Download…", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await item.press("Space");
  await expect(checkbox).toHaveCount(0);

  await more.click();
  await menu.getByRole("menuitem", { name: "Go to filesystem root" }).click();
  await expect(item).toHaveCount(0);
  await more.click();
  await menu.getByRole("menuitem", { name: "Go to home directory" }).click();
  await expect(item).toBeVisible();
});
