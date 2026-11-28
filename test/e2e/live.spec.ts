import { expect, test } from "@playwright/test";

test("shows a load-new-comments affordance from meta polling", async ({ context, page }) => {
  const seeded = await context.request.post("/api/dev/seed-item");
  expect(seeded.ok()).toBeTruthy();
  await page.clock.install();

  let descendants = 3;
  let lastSince = "";
  await page.route("**/api/story/4242/meta", (route) =>
    route.fulfill({ json: { id: 4242, missing: false, descendants } })
  );
  await page.route("**/api/story/4242/comments?since=*", (route) => {
    lastSince = new URL(route.request().url()).searchParams.get("since") ?? "";
    return route.fulfill({
      json: {
        storyId: 4242,
        count: 1,
        truncated: false,
        lastCommentId: 4245,
        total: 3,
        comments: [{ id: 4245 }]
      }
    });
  });

  await page.goto("/item?id=4242");
  await expect(page.locator("#comments")).toBeVisible();
  await page.clock.fastForward(90_000);

  await expect(page.locator("#live-comments")).toBeVisible();
  await expect(page.locator("#live-comments")).toContainText("1 new comment.");
  await expect(page.getByRole("button", { name: "Load new comments" })).toBeVisible();

  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.locator("#live-comments")).toBeHidden();

  descendants = 4;
  await page.clock.fastForward(90_000);
  await expect(page.locator("#live-comments")).toBeVisible();
  expect(lastSince).toBe("4244");
});
