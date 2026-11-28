import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 300 } });

test("read on scroll marks a visible unread reply", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-session?username=scrolluser");
  expect(seed.ok()).toBeTruthy();

  await page.goto("/notifications");
  await expect(page.locator("#unread-count")).toHaveText("1");

  await page.evaluate(() => {
    document.body.style.minHeight = "3000px";
    window.scrollTo(0, 800);
    window.dispatchEvent(new Event("scroll"));
  });
  await page.locator(".notification.is-unread").scrollIntoViewIfNeeded();

  await expect(page.locator("#unread-count")).toHaveText("0");
  await expect(page.locator(".notification.is-unread")).toHaveCount(0);
});
