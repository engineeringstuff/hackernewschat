import { test, expect } from "@playwright/test";

test("topic pages, settings, digest, and stats", async ({ page }) => {
  await page.request.post("/api/dev/seed-session?username=e2e-topics&verified=1");
  const seeded = await page.request.post("/api/dev/seed-topic?username=e2e-topics");
  const { title } = (await seeded.json()) as { title: string };

  await page.goto("/news");
  await expect(page.getByRole("link", { name: "Topics" })).toBeVisible();
  await expect(page.locator('.topic-badge[href="/topic/ai"]').first()).toBeVisible();

  await page.goto("/topics");
  await expect(page.getByRole("heading", { name: "Browse by topic" })).toBeVisible();
  await expect(page.locator('a.topic-index-link[href="/topic/ai"]')).toBeVisible();

  await page.goto("/topic/ai");
  await expect(page.getByText(title).first()).toBeVisible();
  await expect(page.locator(".rank").first()).toHaveText("1.");

  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Topics" })).toBeVisible();
  const aiCheckbox = page.locator('input[name="topic"][value="ai"]');
  await expect(aiCheckbox).toBeChecked();
  await aiCheckbox.uncheck();
  await page.getByRole("button", { name: "Save topics" }).click();
  await page.waitForURL(/\/settings/);
  await expect(page.locator('input[name="topic"][value="ai"]')).not.toBeChecked();

  await page.goto("/notifications?filter=topics");
  await expect(page.getByText(title).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Unsubscribe from AI" })).toBeVisible();

  await page.goto("/topics/stats");
  await expect(page.getByRole("heading", { name: "Topic stats" })).toBeVisible();
  await expect(page.getByText("AI", { exact: true }).first()).toBeVisible();
});

test("follows and unfollows a topic from its page", async ({ page }) => {
  const username = `e2e-follow-${Date.now().toString(36)}`;
  await page.request.post(`/api/dev/seed-session?username=${username}&verified=1`);

  await page.goto("/topic/security");
  const button = page.locator("#topic-follow");
  await expect(button).toBeVisible();
  await expect(button).toHaveText("Follow");

  await button.click();
  await expect(button).toHaveText("Following");
  await expect(page.locator("#topic-follow-status")).toHaveText("Following Security.");

  await page.reload();
  await expect(page.locator("#topic-follow")).toHaveText("Following");

  await page.locator("#topic-follow").click();
  await expect(page.locator("#topic-follow")).toHaveText("Follow");
  await expect(page.locator("#topic-follow-status")).toHaveText("Unfollowed Security.");
});

test("invites signed-out readers to create an account", async ({ page }) => {
  await page.goto("/topic/security");
  await page.locator("#topic-follow").click();

  const dialog = page.locator("#topic-follow-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Follow Security" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Link your username" })).toHaveAttribute(
    "href",
    "/claim"
  );
});
