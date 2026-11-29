import { expect, test } from "@playwright/test";

test("joins and removes an email from the waitlist page", async ({ page }) => {
  const email = `browser-remove-${crypto.randomUUID()}@example.com`;
  await page.goto("/waitlist");
  await page.locator("#waitlist-email").fill(email);
  await page.getByRole("button", { name: "Join the waitlist" }).click();
  await expect(page.getByText("You're on the list.")).toBeVisible();

  await page.locator(".waitlist-manage summary").click();
  await page.locator("#waitlist-remove-email").fill(email);
  await Promise.all([
    page.waitForURL("**/waitlist?status=removed"),
    page.getByRole("button", { name: "Remove my entry" }).click()
  ]);
  await expect(page.getByText("That email was removed.")).toBeVisible();
});
