import { expect, test, type Page } from "@playwright/test";

async function advanceActive(page: Page, milliseconds: number) {
  let remaining = milliseconds;
  while (remaining > 0) {
    const step = Math.min(remaining, 120_000);
    await page.clock.fastForward(step);
    remaining -= step;
    if (remaining > 0) {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    }
  }
}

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
  await advanceActive(page, 120_000);

  await expect(page.locator("#live-comments")).toBeVisible();
  await expect(page.locator("#live-comments")).toContainText("1 new comment.");
  await expect(page.getByRole("button", { name: "Load new comments" })).toBeVisible();

  await page.getByRole("button", { name: "Dismiss comment update" }).click();
  await expect(page.locator("#live-comments")).toBeHidden();

  descendants = 4;
  await advanceActive(page, 120_000);
  await expect(page.locator("#live-comments")).toBeVisible();
  expect(lastSince).toBe("4244");
});

test("shows an edit/delete refresh affordance from the summary check", async ({
  context,
  page
}) => {
  const seeded = await context.request.post("/api/dev/seed-item");
  expect(seeded.ok()).toBeTruthy();
  await page.clock.install();
  await page.route("**/api/story/4242/meta", (route) =>
    route.fulfill({ json: { id: 4242, missing: false, descendants: 2 } })
  );
  await page.route("**/api/story/4242/comments?summary=1", (route) =>
    route.fulfill({
      json: {
        storyId: 4242,
        total: 2,
        truncated: false,
        lastCommentId: 4243,
        lastCommentCreatedAt: 2
      }
    })
  );

  await page.goto("/item?id=4242");
  await page.waitForFunction(() =>
    Boolean(document.querySelector("#comments")?.getAttribute("data-comments-etag"))
  );
  await advanceActive(page, 720_000);

  await expect(page.locator("#live-comments")).toContainText("Comments were edited or deleted.");
  await expect(page.getByRole("button", { name: "Refresh comments" })).toBeVisible();
});

test("polls the real development APIs without route mocks", async ({ context, page }) => {
  const seeded = await context.request.post("/api/dev/seed-item");
  expect(seeded.ok()).toBeTruthy();
  await page.clock.install();
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/story/4242/")) {
      requests.push(new URL(request.url()).pathname + new URL(request.url()).search);
    }
  });

  await page.goto("/item?id=4242");
  await page.waitForFunction(() =>
    Boolean(document.querySelector("#comments")?.getAttribute("data-comments-etag"))
  );
  await advanceActive(page, 120_000);
  await expect.poll(() => requests.some((url) => url.includes("/meta"))).toBe(true);

  await advanceActive(page, 720_000);
  await expect.poll(() => requests.some((url) => url.includes("comments?summary=1"))).toBe(true);
});

test("pauses polling after inactivity and refreshes on focus", async ({ context, page }) => {
  const seeded = await context.request.post("/api/dev/seed-item");
  expect(seeded.ok()).toBeTruthy();
  await page.clock.install();

  let metaRequests = 0;
  await page.route("**/api/story/4242/meta", (route) => {
    metaRequests += 1;
    return route.fulfill({ json: { id: 4242, missing: false, descendants: 3 } });
  });
  await page.route("**/api/story/4242/comments?since=*", (route) =>
    route.fulfill({
      json: {
        storyId: 4242,
        count: 0,
        truncated: false,
        lastCommentId: 4244,
        total: 3,
        comments: []
      }
    })
  );

  await page.goto("/item?id=4242");
  await expect(page.locator("#comments")).toBeVisible();

  await page.clock.fastForward(120_000);
  await expect.poll(() => metaRequests).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(100);
  await page.clock.fastForward(120_000);
  await expect.poll(() => metaRequests).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(100);
  await page.clock.fastForward(60_000);
  await page.waitForTimeout(50);
  const pausedAt = metaRequests;

  await page.clock.fastForward(180_000);
  await page.waitForTimeout(50);
  expect(metaRequests).toBe(pausedAt);

  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => metaRequests).toBeGreaterThan(pausedAt);
});
