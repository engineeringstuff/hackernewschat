import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

const TAGS = ["wcag2a", "wcag2aa"];

async function expectNoViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(results.violations).toEqual([]);
}

test("home page has no WCAG A/AA violations", async ({ page }) => {
  await page.goto("/");
  await expectNoViolations(page);
});

test("highlighted new comments have no WCAG A/AA violations", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  await page.goto("/item?id=4242");
  await page.evaluate(() => sessionStorage.setItem("comments-new-after:4242", "4242"));
  await page.reload();

  await expect(page.locator(".comment-new").first()).toBeVisible();
  await expectNoViolations(page);
});

test("about page has no WCAG A/AA violations", async ({ page }) => {
  await page.goto("/about");
  await expectNoViolations(page);
});

test("hovered links and keyboard focus remain accessible", async ({ page }) => {
  await page.goto("/");

  await page.locator("main a").first().hover();
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(results.violations).toEqual([]);

  await page.keyboard.press("Tab");
  const outline = await page.evaluate(() => {
    const active = document.activeElement;
    if (!active) {
      return null;
    }
    const style = getComputedStyle(active);
    return { width: style.outlineWidth, style: style.outlineStyle };
  });

  expect(outline?.width).not.toBe("0px");
  expect(outline?.style).not.toBe("none");
});

test("item page has no WCAG A/AA violations", async ({ page, request }) => {
  await request.post("/api/dev/seed-item");
  await page.goto("/item?id=4242");
  await expectNoViolations(page);
});

test("offline page has no WCAG A/AA violations", async ({ page }) => {
  await page.goto("/offline");
  await expectNoViolations(page);
});

test("dark mode home has no WCAG A/AA violations", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await expectNoViolations(page);
});

test("privacy page has no WCAG A/AA violations", async ({ page }) => {
  await page.goto("/privacy");
  await expectNoViolations(page);
});

test("settings page has no WCAG A/AA violations", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-session?username=a11ysettings&verified=1");
  expect(seed.ok()).toBeTruthy();
  await page.goto("/settings");
  await expect(page.locator("#push-toggle")).toBeVisible();
  await expect(page.locator("#push-toggle")).toHaveText("Enable push");
  await expectNoViolations(page);

  await page.locator("#purge-account button[type=submit]").click();
  await expect(page.locator("#purge-dialog")).toBeVisible();
  await expectNoViolations(page);
});
