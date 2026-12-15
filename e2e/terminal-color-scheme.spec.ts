import { expect, openLocalTerminal, test } from "./fixtures";

test.use({ locale: "en-US" });

const ESC = "\x1b";

test("TUIs can detect and follow the light/dark appearance", async ({ page, backend }) => {
  await openLocalTerminal(page, backend);
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const pick = async (theme: "Light" | "Dark") => {
    await page.keyboard.press("Meta+,");
    await dialog.getByRole("tab", { name: "Appearance", exact: true }).click();
    await dialog.getByRole("radio", { name: theme, exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  };
  await pick("Light");
  const writesAfter = async (output: string) => {
    const before = (await backend.ptyWrites(1)).length;
    await backend.emitPtyOutput(1, output);
    await expect.poll(async () => (await backend.ptyWrites(1)).length).toBeGreaterThan(before);
    return (await backend.ptyWrites(1)).slice(before);
  };

  // OSC 11/10 answer with the light canvas and its ink; ?996n says light.
  expect(await writesAfter(`${ESC}]11;?${ESC}\\`)).toBe(`${ESC}]11;rgb:ffff/ffff/ffff${ESC}\\`);
  expect(await writesAfter(`${ESC}]10;?${ESC}\\`)).toMatch(new RegExp(`^${ESC}\\]10;rgb:[0-4][0-9a-f]{3}/`));
  expect(await writesAfter(`${ESC}[?996n`)).toBe(`${ESC}[?997;2n`);
  expect(await writesAfter(`${ESC}[?2031$p`)).toBe(`${ESC}[?2031;2$y`);

  // Mode 2031 subscribes to unsolicited reports when the appearance flips.
  await backend.emitPtyOutput(1, `${ESC}[?2031h`);
  expect(await writesAfter(`${ESC}[?2031$p`)).toBe(`${ESC}[?2031;1$y`);
  const beforeFlip = (await backend.ptyWrites(1)).length;
  await pick("Dark");
  await expect.poll(async () => (await backend.ptyWrites(1)).slice(beforeFlip)).toContain(`${ESC}[?997;1n`);
  expect(await writesAfter(`${ESC}]11;?${ESC}\\`)).toMatch(new RegExp(`^${ESC}\\]11;rgb:1[0-9a-f]{3}/`));

  // Without the subscription the shell never sees an unsolicited report.
  await backend.emitPtyOutput(1, `${ESC}[?2031l`);
  const beforeQuiet = (await backend.ptyWrites(1)).length;
  await pick("Light");
  expect(await writesAfter(`${ESC}[?996n`)).toBe(`${ESC}[?997;2n`);
  expect((await backend.ptyWrites(1)).slice(beforeQuiet)).toBe(`${ESC}[?997;2n`);
});
