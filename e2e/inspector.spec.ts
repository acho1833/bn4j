import { expect, test } from "@playwright/test";

for (const width of [320, 390, 1024, 1440]) {
  test(`selected details reachable without canvas at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width === 1024 ? 768 : 844 });
    await page.goto(process.env.BN4J_VERIFY_URL ?? "http://127.0.0.1:3187");
    const node = page.getByRole("button", {
      name: "node 001: Employee · Person",
      exact: true,
    });
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      if (await node.evaluate((element) => element === document.activeElement))
        break;
    }
    await expect(node).toBeFocused();
    const before = await page.evaluate(() => window.scrollY);
    await page.keyboard.press("Enter");
    await expect(node).toBeFocused();
    const details = page.getByRole("button", {
      name: "View selected details",
      exact: true,
    });
    await expect(details).toBeInViewport({ ratio: 1 });
    await page.screenshot({
      path: testInfo.outputPath(`selected-${width}.png`),
    });
    await page.keyboard.press("Tab");
    await expect(details).toBeFocused();
    await page.keyboard.press("Enter");
    const close = page.getByRole("button", {
      name: "Close inspector",
      exact: true,
    });
    await expect(close).toBeFocused();
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByRole("heading", { name: "Labels", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    if (width === 1440)
      expect(await page.evaluate(() => window.scrollY)).toBe(before);
    await page.screenshot({
      path: testInfo.outputPath(`details-${width}.png`),
    });
    await page.keyboard.press("Escape");
    await expect(node).toBeFocused();
    await page.keyboard.press("ArrowDown");
    const next = page.getByRole("button", {
      name: "node 1: Person",
      exact: true,
    });
    await expect(next).toBeFocused();
    await node.click();
    await details.click();
    await expect(close).toBeFocused();
    await expect(close).toBeInViewport({ ratio: 1 });
    await close.click();
    await expect(node).toBeFocused();
    await node.click();
    await details.click();
    await page
      .getByRole("button", { name: "Clear selection", exact: true })
      .click();
    await expect(node).toBeFocused();
    await expect(
      page.getByRole("complementary", { name: "Entity inspector" }),
    ).toHaveCount(0);
  });
}

test("keyboard investigation, exact identities, empty result and both themes", async ({
  page,
}, testInfo) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto(process.env.BN4J_VERIFY_URL ?? "http://127.0.0.1:3187");
  await expect(page.locator("main")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("heading", { name: "Entities 5" })).toBeVisible();
  const node = page.getByRole("button", {
    name: "node 001: Employee · Person",
    exact: true,
  });
  // Reach the list through sequential keyboard navigation from the document.
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    if (await node.evaluate((element) => element === document.activeElement))
      break;
  }
  await expect(node).toBeFocused();
  await page.keyboard.press("Enter");
  const inspector = page.getByRole("complementary", {
    name: "Entity inspector",
  });
  await expect(
    inspector.getByText('"9007199254740993"', { exact: true }),
  ).toBeVisible();
  await expect(inspector.getByText("Employee", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "relationship parallel: KNOWS",
      exact: true,
    }),
  ).toContainText("since 2020");
  await expect(
    page.getByRole("button", { name: "relationship 001: KNOWS", exact: true }),
  ).toContainText("No since property");
  await expect(
    page.getByRole("button", {
      name: "relationship parallel: KNOWS",
      exact: true,
    }),
  ).toContainText("Ada → Grace");
  await page.screenshot({
    path: testInfo.outputPath("workspace-dark.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Light theme", exact: true }).click();
  await expect(page.locator("main")).toHaveAttribute("data-theme", "light");
  await page.screenshot({
    path: testInfo.outputPath("workspace-light.png"),
    fullPage: true,
  });
  const close = page.getByRole("button", { name: "Close inspector" });
  await close.focus();
  await page.keyboard.press("Escape");
  await expect(node).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Open inspector" }),
  ).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(
    inspector.getByRole("heading", { name: "Relationship", exact: true }),
  ).toBeVisible();
  await expect(inspector.getByText("KNOWS", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "relationship parallel: KNOWS", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(inspector.getByText("2020", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(
    inspector.getByText("Source → target · self-loop", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Clear selection", exact: true })
    .click();
  await expect(inspector).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "relationship loop: SELF", exact: true }),
  ).toBeFocused();
  await page.route("**/api/trpc/initial?*", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        result: {
          data: {
            graph: { nodes: [], relationships: [] },
            recordCount: 0,
            hasMore: false,
            execution: {
              template: "synthetic empty read",
              parameters: { fetchLimit: 26 },
            },
            paging: { limit: 25, hasMore: false, nextCursor: null },
          },
        },
      }),
    }),
  );
  await page.getByRole("button", { name: "Run live preset" }).click();
  await expect(
    page.getByRole("heading", { name: "No entities returned" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Entities 0" })).toBeVisible();
  await expect(inspector).toHaveCount(0);
  await page.getByRole("button", { name: "Show sample" }).click();
  await expect(page.getByRole("heading", { name: "Entities 5" })).toBeVisible();
});
