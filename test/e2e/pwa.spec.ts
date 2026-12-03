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
  await expect(page.locator("#ios-install")).toContainText("push notifications");
  await expect(page.locator("#ios-install")).toContainText("Add to Home Screen");

  await context.close();
});

test("iOS install hint can be dismissed and stays dismissed", async ({ browser }) => {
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
  const hint = page.locator("#ios-install");
  await expect(hint).toBeVisible();
  await page.getByRole("button", { name: "Dismiss install hint" }).click();
  await expect(hint).toBeHidden();

  await page.reload();
  await expect(hint).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("hackandchat:ios-install-dismissed"))).toBe(
    "1"
  );

  await context.close();
});

test("tells iOS users to install before enabling push", async ({ browser }) => {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    viewport: {
      width: 1024,
      height: 768
    }
  });
  const username = `iospush-${crypto.randomUUID().slice(0, 8)}`;
  const seed = await context.request.post(`/api/dev/seed-session?username=${username}&verified=1`);
  expect(seed.ok()).toBeTruthy();

  const page = await context.newPage();
  await page.goto("/settings");

  await expect(page.locator("#push-ios-install")).toBeVisible();
  await expect(page.locator("#push-ios-install")).toContainText("Add to Home Screen");
  await expect(page.locator("#push-toggle")).toBeDisabled();
  await expect(page.locator("#push-toggle")).toHaveText("Install to enable push");
  await expect(page.locator("#push-status")).toHaveText(
    "Install Hack and Chat to enable push notifications."
  );
  await expect(page.locator("#push-status")).not.toContainText("does not support");

  await context.close();
});

test("install button is hidden when no install prompt is available", async ({ page }) => {
  await page.goto("/");
  const button = page.locator("#install-app");
  await expect(button).toBeHidden();
  const display = await button.evaluate((element) => getComputedStyle(element).display);
  expect(display).toBe("none");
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
