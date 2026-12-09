import { expect, openLocalTerminal, test } from "./fixtures";

test.use({ locale: "en-US" });

// ESC[999C then 5 left: the 6-char match ends in the last column.
const atRightEnd = (row: number) => `\x1b[${row};1H\x1b[999C\x1b[5DZEBRA9`;

test("the terminal search bar steps aside from the match it would cover", async ({ page, backend }) => {
  await openLocalTerminal(page, backend);
  await backend.emitPtyOutput(1, `\x1b[2J${atRightEnd(1)}\r\nline 1\r\n`);
  await expect(page.locator(".xterm-rows")).toContainText("line 1");
  const bar = page.locator(".terminal-search-bar-div");

  await page.keyboard.press("Meta+f");
  await expect(bar.getByRole("textbox")).toBeFocused();
  await page.keyboard.type("ZEBRA9");
  const stepTo = (count: string) => expect(async () => {
    await page.keyboard.press("Enter");
    await expect(bar).toContainText(count, { timeout: 500 });
  }).toPass();
  await stepTo("1/1");
  await expect(bar).toHaveAttribute("data-placement", "bottom");

  // Reopening reruns the remembered query before the bar mounts.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+f");
  await expect(bar).toHaveAttribute("data-placement", "bottom");

  // A match under the bottom slot sends the bar back to the top.
  const rows = Number((await page.getByText(/^\d+×\d+$/).textContent())!.split("×")[1]);
  await backend.emitPtyOutput(1, atRightEnd(rows));
  // Enter re-searches the new output once it is parsed.
  await stepTo("2/2");
  await expect(bar).toHaveAttribute("data-placement", "top");
});
