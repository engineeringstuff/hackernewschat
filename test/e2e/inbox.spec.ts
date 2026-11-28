import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 2000 } });

test("seeded M1 inbox renders and supports dismiss/restore", async ({ page, context }) => {
  const seed = await context.request.post("/api/dev/seed-session");
  expect(seed.ok()).toBeTruthy();

  await page.goto("/notifications");
  await expect(page.getByText("Signed in as devuser")).toBeVisible();

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(results.violations).toEqual([]);
  await expect(page.locator("#unread-count")).toHaveText("1");
  await expect(page.locator("#unread-badge")).toHaveText("1");
  await expect(page.getByText("Dev reply")).toBeVisible();

  await page.getByRole("button", { name: "Mark read" }).click();
  await expect(page.locator("#unread-count")).toHaveText("0");
  await expect(page.locator("#unread-badge")).toBeHidden();

  await Promise.all([
    page.waitForEvent("load"),
    page.locator("[data-notification-action=dismiss]").first().click()
  ]);
  await page.goto("/notifications?filter=dismissed");
  await expect(page.locator("[data-notification-action=restore]").first()).toBeVisible();
});

test("bulk dismiss and undo", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-session?username=bulkuser");
  expect(seed.ok()).toBeTruthy();

  await page.goto("/notifications");
  await page
    .getByRole("checkbox", { name: /Select reply/ })
    .first()
    .check();
  await expect(page.locator("#unread-badge")).toHaveText("1");
  await page.getByRole("button", { name: "Dismiss selected" }).click();
  await expect(page.locator("#unread-badge")).toBeHidden();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();

  await Promise.all([
    page.waitForEvent("load"),
    page.getByRole("button", { name: "Undo" }).click()
  ]);
  await expect(page.getByText("Dev reply")).toBeVisible();
});
