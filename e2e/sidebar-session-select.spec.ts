import { expect, openLocalTerminal, terminalSessionIds, test } from "./fixtures";

test.use({ locale: "en-US" });

test("clicking an inactive session card selects it", async ({ page, backend }) => {
  await openLocalTerminal(page, backend);
  await page.getByRole("button", { name: "New terminal", exact: true }).click();
  await expect.poll(() => backend.openPtyIds()).toEqual([1, 2]);

  const [firstId, secondId] = await terminalSessionIds(page);
  const card = (id: string) => page.locator(`[data-session-card-id="${id}"] .session-card-select`);
  await expect(card(secondId)).toHaveAttribute("aria-current", "page");
  await expect(card(firstId)).not.toHaveAttribute("aria-current", "page");

  await card(firstId).click();
  await expect(card(firstId)).toHaveAttribute("aria-current", "page");
  await expect(card(secondId)).not.toHaveAttribute("aria-current", "page");

  await card(secondId).click();
  await expect(card(secondId)).toHaveAttribute("aria-current", "page");
});

test("dragging a session card reorders it without selecting it", async ({ page, backend }) => {
  await openLocalTerminal(page, backend);
  await page.getByRole("button", { name: "New terminal", exact: true }).click();
  await expect.poll(() => backend.openPtyIds()).toEqual([1, 2]);

  const [firstId, secondId] = await terminalSessionIds(page);
  const order = () => page.locator("[data-session-card-id]").evaluateAll((els) => els.map((el) => el.getAttribute("data-session-card-id")));
  const card = (id: string) => page.locator(`[data-session-card-id="${id}"] .session-card-select`);
  await expect.poll(order).toEqual([firstId, secondId]);

  const from = (await card(firstId).boundingBox())!;
  const to = (await card(secondId).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2 + 4, { steps: 8 });
  await page.mouse.up();

  await expect.poll(order).toEqual([secondId, firstId]);
  await expect(card(secondId)).toHaveAttribute("aria-current", "page");
  await expect(card(firstId)).not.toHaveAttribute("aria-current", "page");
});
