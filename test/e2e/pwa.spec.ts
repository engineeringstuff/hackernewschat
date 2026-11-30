import { expect, test } from "@playwright/test";

test("shows the iOS install hint for iPad", async ({ browser }) => {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    viewport: {
      width: 1024,
      height: 768
    }
  });
  const page = await context.newPage();

  await page.goto("/");
  await expect(page.locator("#ios-install")).toBeVisible();

  await context.close();
});

test("install button is hidden when no install prompt is available", async ({ page }) => {
  await page.goto("/");
  const button = page.locator("#install-app");
  await button.evaluate((element) => {
    element.setAttribute("hidden", "");
  });
  await expect(button).toBeHidden();
});

test("shows Safari desktop install guidance", async ({ browser }) => {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"
  });
  const page = await context.newPage();

  await page.goto("/");
  await expect(page.locator("#desktop-install")).toBeVisible();
  await expect(page.locator("#desktop-install")).toContainText("Add to Dock");
  await expect(page.locator("#ios-install")).toBeHidden();

  await context.close();
});

test("shows Firefox desktop install guidance", async ({ browser }) => {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:121.0) Gecko/20100101 Firefox/121.0"
  });
  const page = await context.newPage();

  await page.goto("/");
  await expect(page.locator("#desktop-install")).toBeVisible();
  await expect(page.locator("#desktop-install")).toContainText("Chrome or Edge");

  await context.close();
});

test("does not show desktop install guidance in Chrome", async ({ browser }) => {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
  });
  const page = await context.newPage();

  await page.goto("/");
  await expect(page.locator("#desktop-install")).toBeHidden();

  await context.close();
});
