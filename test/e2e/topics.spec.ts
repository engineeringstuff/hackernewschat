import { test, expect } from "@playwright/test";

test("topic pages, settings, digest, and stats", async ({ page }) => {
  await page.request.post("/api/dev/seed-session?username=e2e-topics&verified=1");
  const seeded = await page.request.post("/api/dev/seed-topic?username=e2e-topics");
  const { title } = (await seeded.json()) as { title: string };

  await page.goto("/news");
  await expect(page.getByRole("link", { name: "Topics" })).toBeVisible();
  await expect(page.locator('.topic-badge[href="/topic/ai"]')).toBeVisible();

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
