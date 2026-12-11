import { expect, test } from "@playwright/test";

test("keyboard investigation, exact identities, empty result and both themes", async ({
  page,
}, testInfo) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto("http://localhost:3111");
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
  await page.getByRole("button", { name: "Show empty result" }).click();
  await expect(
    page.getByRole("heading", { name: "No entities returned" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Entities 0" })).toBeVisible();
  await expect(inspector).toHaveCount(0);
  await page.getByRole("button", { name: "Load sample" }).click();
  await expect(page.getByRole("heading", { name: "Entities 5" })).toBeVisible();
});
