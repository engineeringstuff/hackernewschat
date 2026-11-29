import { expect, test } from "@playwright/test";

test("shows an update banner instead of a native confirm", async ({ page }) => {
  await page.addInitScript(() => {
    const worker = { state: "installed", postMessage: () => undefined };
    const registration = new EventTarget();
    Object.assign(registration, { waiting: worker, installing: null });

    const container = new EventTarget();
    Object.assign(container, {
      controller: {},
      register: async () => registration
    });

    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: container });
  });

  page.on("dialog", (dialog) => dialog.dismiss());
  await page.goto("/");
  await expect(page.locator("#update-banner")).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh" })).toBeVisible();
});
