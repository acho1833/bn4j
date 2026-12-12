import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test.use({
  launchOptions: {
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  },
});

test("small workspace text contrasts with its rendered backgrounds", async ({
  page,
}, testInfo) => {
  await page.goto(process.env.BN4J_TEST_URL ?? "http://127.0.0.1:3646");
  await expect(page.locator("main")).toHaveAttribute("data-theme", "dark");
  const measurements = [];
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    for (const theme of ["dark", "light"]) {
      await page
        .locator("main")
        .evaluate(
          (element, value) => element.setAttribute("data-theme", value),
          theme,
        );
      await page.locator('[data-kind="node"][data-entity-id="001"]').click();
      await page
        .getByRole("button", { name: "View selected details", exact: true })
        .click();
      const results = await page
        .locator(
          ".scene-help, .scene-toolbar button, .scene-toolbar span, .muted, .query-counts, .eyebrow, .small-tag, .list-help, .entity-title, .entity-id, .edge-direction, .relationship-hint, .view-details, .list-footer, .canvas-footer, .status-pill, h4, .label, .properties dt, .properties dd, .value-type, .text-button, .workspace-footer, .brand",
        )
        .evaluateAll((elements) => {
          const context = document.createElement("canvas").getContext("2d");
          if (!context) throw new Error("Canvas color conversion unavailable");
          const rgba = (color: string) => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            return Array.from(context.getImageData(0, 0, 1, 1).data);
          };
          const luminance = (rgb: number[]) =>
            rgb
              .slice(0, 3)
              .map((value) => {
                const v = value / 255;
                return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
              })
              .reduce(
                (sum, value, index) =>
                  sum + value * [0.2126, 0.7152, 0.0722][index],
                0,
              );
          return elements
            .filter((element) => element.getClientRects().length > 0)
            .map((element) => {
              const style = getComputedStyle(element);
              let parent: Element | null = element;
              let background = [0, 0, 0, 0];
              while (parent && background[3] < 255) {
                const next = rgba(getComputedStyle(parent).backgroundColor);
                const alpha = background[3] / 255;
                const nextAlpha = next[3] / 255;
                const total = alpha + nextAlpha * (1 - alpha);
                background = [0, 1, 2]
                  .map((index) =>
                    total
                      ? (background[index] * alpha +
                          next[index] * nextAlpha * (1 - alpha)) /
                        total
                      : 0,
                  )
                  .concat(total * 255);
                parent = parent.parentElement;
              }
              const foreground = rgba(style.color);
              const a = luminance(foreground),
                b = luminance(background);
              return {
                selector: element.className || element.tagName,
                text: element.textContent?.slice(0, 80),
                color: style.color,
                background,
                ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
              };
            });
        });
      measurements.push({ width, theme, results });
      await page
        .getByRole("button", { name: "Close inspector", exact: true })
        .focus();
      await page.keyboard.press("Tab");
      await page.screenshot({
        path: testInfo.outputPath(`${theme}-${width}.png`),
        fullPage: true,
      });
      await page
        .getByRole("button", { name: "Close inspector", exact: true })
        .click();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
  }
  await writeFile(
    testInfo.outputPath("measurements.json"),
    JSON.stringify(measurements, null, 2),
  );
  await testInfo.attach("contrast measurements", {
    path: testInfo.outputPath("measurements.json"),
    contentType: "application/json",
  });
  const failures = measurements.flatMap(({ width, theme, results }) =>
    results
      .filter(({ ratio }) => ratio < 4.5)
      .map((result) => ({ width, theme, ...result })),
  );
  expect(failures).toEqual([]);
});
