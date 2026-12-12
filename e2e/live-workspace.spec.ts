import { expect, test } from "@playwright/test";

test("read-only live investigation preserves context through paging and recovery", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  let reads = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/trpc")) reads++;
  });
  await page.goto(process.env.BN4J_VERIFY_URL ?? "http://127.0.0.1:3187");
  await expect(
    page.getByText("SAMPLE WORKSPACE", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("canvas")).toBeVisible();
  expect(reads).toBe(0);
  await page.screenshot({
    path: testInfo.outputPath("sample-desktop.png"),
    fullPage: true,
  });
  await page.getByLabel("Page rows").fill("1");
  await page.getByRole("button", { name: "Run live preset" }).click();
  await expect(
    page.getByText("LIVE · READ ONLY", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("status").first()).toContainText(
    "Partial result",
  );
  await page.locator("summary").filter({ hasText: "Cypher" }).click();
  await expect(page.locator("pre").first()).toContainText("MATCH (n)");
  await expect(page.locator("pre").last()).toContainText('"fetchLimit": 2');
  await page
    .getByRole("button")
    .filter({
      has: page.locator(".entity-title", { hasText: "Synthetic hub" }),
    })
    .click();
  const canvas = page.locator("canvas");
  await page.getByRole("button", { name: "Pin node", exact: true }).click();
  await page
    .getByRole("button", { name: "Position controls", exact: true })
    .click();
  await page.getByRole("button", { name: "Pan right", exact: true }).click();
  const camera = await canvas.getAttribute("data-camera");
  const positions = JSON.parse(
    (await canvas.getAttribute("data-positions")) ?? "[]",
  ) as { id: string; x: number; y: number; pinned?: boolean }[];
  await page.locator("summary").filter({ hasText: "Filters" }).click();
  await page
    .getByRole("button", { name: "Expand selected node", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Load next page" }),
  ).toBeEnabled();
  const priorCypher = await page.locator("pre").last().textContent();
  const priorPositions = await canvas.getAttribute("data-positions");
  await page.route(
    "**/api/trpc/neighborhood?*",
    (route) => route.abort("failed"),
    { times: 1 },
  );
  await page.getByRole("button", { name: "Load next page" }).click();
  await expect(page.getByRole("status").first()).toContainText("Read failed");
  expect(await canvas.getAttribute("data-positions")).toBe(priorPositions);
  expect(await page.locator("pre").last().textContent()).toBe(priorCypher);
  await page.getByRole("button", { name: "Retry read" }).click();
  await expect(page.getByRole("status").first()).toContainText(
    "Partial result",
  );
  await page.getByLabel("Page rows").fill("2");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/trpc/neighborhood?*",
    async (route) => {
      await held;
      await route.abort().catch(() => {});
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Load next page" }).click();
  await expect(page.getByRole("status").first()).toContainText(
    "Loading read-only page",
  );
  await page.getByRole("button", { name: "Cancel read" }).click();
  await expect(page.getByRole("status").first()).toContainText(
    "Read cancelled",
  );
  release();
  await page.getByRole("button", { name: "Retry read" }).click();
  await expect(page.getByRole("status").first()).toContainText(
    "Partial result",
  );
  await page.getByRole("button", { name: "Load next page" }).click();
  await expect(
    page.getByText("No more records in this scope.", { exact: false }),
  ).toBeVisible();
  expect(await canvas.getAttribute("data-camera")).toBe(camera);
  const after = JSON.parse(
    (await canvas.getAttribute("data-positions")) ?? "[]",
  ) as typeof positions;
  for (const position of positions)
    expect(after.find((item) => item.id === position.id)).toEqual(position);
  expect(new Set(after.map((item) => item.id)).size).toBe(after.length);
  expect(after).toHaveLength(4);
  const relationshipIds = await page
    .locator('button[data-kind="relationship"]')
    .evaluateAll((buttons) =>
      buttons.map((button) => (button as HTMLElement).dataset.entityId),
    );
  expect(relationshipIds).toHaveLength(6);
  expect(new Set(relationshipIds).size).toBe(6);
  await expect(
    page.getByRole("button", { name: "Unpin node", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("combobox", { name: "Direction", exact: true })
    .selectOption("incoming");
  await expect(
    page.getByRole("button", { name: "Expand selected node", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByText("No more records in this scope.", { exact: false }),
  ).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("live-desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: testInfo.outputPath("live-390.png"),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("link", { name: "Jump to entities" }).click();
  await expect(
    page.getByRole("heading", { name: "Entities", exact: false }),
  ).toBeInViewport();
  await page.getByRole("button", { name: "View selected details" }).click();
  await expect(
    page.getByRole("button", { name: "Close inspector" }),
  ).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Close inspector" }),
  ).toBeInViewport();
  await page
    .getByRole("combobox", { name: "Relationship type", exact: true })
    .fill("OTHER");
  await page
    .getByRole("button", { name: "Expand selected node", exact: true })
    .click();
  await expect(page.getByRole("status").first()).toContainText("Read complete");
  await expect(page.locator("pre").first()).toContainText("(n)<-[r]-(m)");
  await expect(page.locator("pre").last()).toContainText(
    '"relationshipType": "OTHER"',
  );
  await expect(
    page.getByText("This page added no new identities."),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Direction", exact: true })
    .selectOption("outgoing");
  await page
    .getByRole("combobox", { name: "Relationship type", exact: true })
    .fill("KNOWS");
  await page
    .getByRole("button", { name: "Expand selected node", exact: true })
    .click();
  await expect(page.getByRole("status").first()).toContainText(
    "Partial result",
  );
  await expect(page.locator("pre").first()).toContainText("(n)-[r]->(m)");
  await expect(page.locator("pre").last()).toContainText(
    '"relationshipType": "KNOWS"',
  );
});
