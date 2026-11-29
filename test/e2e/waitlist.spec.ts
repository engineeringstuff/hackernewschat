import { expect, test } from "@playwright/test";

test("joins and removes an email from the waitlist page", async ({ page }) => {
  const email = `browser-remove-${crypto.randomUUID()}@example.com`;
  await page.goto("/waitlist");
  await page.locator("#waitlist-email").fill(email);
  await page.getByRole("button", { name: "Join the beta" }).click();
  await expect(page.getByText("You're on the list.")).toBeVisible();

  await page.getByLabel("Remove an email from this browser").fill(email);
  await Promise.all([
    page.waitForURL("**/waitlist?status=removed"),
    page.getByRole("button", { name: "Remove my email" }).click()
  ]);
  await expect(page.getByText("That email was removed.")).toBeVisible();
});
