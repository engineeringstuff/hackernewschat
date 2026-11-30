import { expect, test } from "@playwright/test";

test("device UI mints a copyable code and device ID", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-session?username=pairuser");
  expect(seed.ok()).toBeTruthy();

  await page.goto("/pair");
  await page.getByRole("button", { name: "Create a 6-digit device code" }).click();
  await expect(page.locator("#pair-code")).toContainText("Device ID:");
  await expect(page.locator("#copy-pair")).toBeVisible();
});

test("no-JS claim submission fails clearly", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();

  await page.goto("/claim");
  await page.getByLabel("Hacker News username").fill("someone");
  await page.getByRole("button", { name: "Claim username" }).click();

  await expect(page.getByText("JavaScript required")).toBeVisible();
  await context.close();
});

test("settings page shows account, devices, and unread badge", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-session?username=settingsuser");
  expect(seed.ok()).toBeTruthy();

  await page.goto("/notifications");
  await page.getByRole("link", { name: "Settings" }).first().click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByText("Playwright inbox test").first()).toBeVisible();
  await expect(page.locator("#unread-badge")).toHaveText("1");

  const dangerBackground = await page
    .locator("#purge-account .danger-button")
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(dangerBackground).toBe("rgb(138, 20, 20)");
});

test("recover page renders the profile-proof flow", async ({ page }) => {
  await page.goto("/recover");
  await expect(page.getByRole("heading", { name: "Recover access" })).toBeVisible();
  await expect(page.getByLabel("Hacker News username").first()).toBeVisible();
});

test("restores a scheduled recovery after reload", async ({ page }) => {
  await page.goto("/recover");
  await page.evaluate(() => {
    const now = Math.floor(Date.now() / 1000);
    localStorage.setItem(
      "hackandchat-recovery",
      JSON.stringify({
        username: "alice",
        token: "recovery-token",
        secret: "recovery-secret",
        text: "hackandchat-verify-recovery-token",
        expiresAt: now + 3600,
        executeAfter: now + 86400
      })
    );
  });

  await page.reload();
  await expect(page.getByText(/Recovery scheduled for/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Check recovery status" })).toBeVisible();
});

test("saves preferences and signs out all devices", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-session?username=settingsactions");
  expect(seed.ok()).toBeTruthy();

  await page.goto("/settings");
  const replies = page.getByRole("checkbox", { name: "Notify me about replies to my comments" });
  await replies.uncheck();
  await page.getByLabel("Muted authors, one per line").fill("bob\ncarol");
  await page.getByRole("button", { name: "Save preferences" }).click();
  await expect(page.getByText("Preferences saved.")).toBeVisible();

  await page.reload();
  await expect(replies).not.toBeChecked();
  await expect(page.getByLabel("Muted authors, one per line")).toHaveValue("bob\ncarol");

  await page.getByRole("button", { name: "Sign out all devices" }).click();
  await page.waitForURL("**/");
  await page.goto("/notifications");
  await expect(page.getByText("Link your Hacker News username")).toBeVisible();
});

test("deletes the account from settings after confirming the dialog", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-session?username=purgeuser");
  expect(seed.ok()).toBeTruthy();

  await page.goto("/settings");
  await page.locator("#purge-account button[type=submit]").click();
  await expect(page.locator("#purge-dialog")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("#purge-dialog")).toBeHidden();
  await expect(page).toHaveURL(/\/settings$/);

  await page.locator("#purge-account button[type=submit]").click();
  await page.locator("#purge-confirm button[type=submit]").click();
  await page.waitForURL("**/");
  await page.goto("/notifications");
  await expect(page.getByText("Link your Hacker News username")).toBeVisible();
});

test("settings push controls show and remove the device subscription", async ({
  context,
  page
}) => {
  const username = `pushui-${crypto.randomUUID().slice(0, 8)}`;
  const seed = await context.request.post(
    `/api/dev/seed-session?username=${username}&verified=1&push=1`
  );
  expect(seed.ok()).toBeTruthy();

  await page.goto("/settings");
  await expect(page.locator("#push-toggle")).toBeVisible();
  await expect(page.getByText("Push subscription on file")).toBeVisible();

  await page
    .getByRole("button", { name: /Remove push/ })
    .first()
    .click();
  await expect(page.getByText("Push subscription on file")).toHaveCount(0);
});

test("resumes a saved recovery code", async ({ page }) => {
  await page.goto("/recover");
  await page.getByText("Resume with a saved recovery code").click();
  await page.getByLabel("Hacker News username").last().fill("alice");
  await page.getByLabel("Recovery code").fill("token-value:secret-value");
  await page.getByRole("button", { name: "Resume recovery" }).click();
  await expect(page.locator("#recover-result")).toContainText("Recovery code:");
  await expect(page.locator("#recover-result")).toContainText("I have added it");
});
