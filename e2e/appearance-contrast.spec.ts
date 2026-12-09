import { contrastRatio } from "../src/styles/shell-tint-contrast";
import { expect, openLocalTerminal, test } from "./fixtures";

test.use({ locale: "en-US" });

for (const theme of ["Light", "Dark"] as const) {
  test(`${theme} selected font toggles retain AA contrast after repeated toggles`, async ({ page, backend }) => {
    await openLocalTerminal(page, backend);
    await page.keyboard.press("Meta+,");
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("radio", { name: theme, exact: true }).click();
    await dialog.getByRole("button", { name: "Advanced", exact: true }).click();

    for (const name of ["Nerd Font", "Ligatures"]) {
      const toggle = dialog.getByRole("switch", { name, exact: true });
      if (await toggle.getAttribute("aria-checked") === "true") await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "false");

      for (let cycle = 0; cycle < 2; cycle += 1) {
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-checked", "true");
        await expect.poll(async () => toggle.evaluate((element) => {
          const track = element.firstElementChild as HTMLElement | null;
          if (!track) return false;
          const probe = document.createElement("span");
          probe.style.backgroundColor = "var(--c-accent)";
          element.parentElement!.appendChild(probe);
          const expected = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return getComputedStyle(track).backgroundColor === expected;
        })).toBe(true);

        const colors = await toggle.evaluate((element) => {
          const track = element.firstElementChild as HTMLElement;
          const knob = track.firstElementChild as HTMLElement;
          const canvas = document.createElement("canvas");
          canvas.width = 1;
          canvas.height = 1;
          const context = canvas.getContext("2d")!;
          const toHex = (cssColor: string) => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = cssColor;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
            return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
          };
          return {
            foreground: toHex(getComputedStyle(knob).backgroundColor),
            background: toHex(getComputedStyle(track).backgroundColor),
          };
        });
        expect(contrastRatio(colors.foreground, colors.background)).toBeGreaterThanOrEqual(4.5);

        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-checked", "false");
      }
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
}
