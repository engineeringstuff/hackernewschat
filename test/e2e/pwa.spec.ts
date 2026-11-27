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
