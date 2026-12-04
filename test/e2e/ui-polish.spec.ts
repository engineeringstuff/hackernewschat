import { expect, test } from "@playwright/test";

test("legal pages stay within the mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });

  for (const path of ["/privacy", "/terms", "/security", "/dmca"]) {
    await page.goto(path);
    const overflows = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflows, path).toBe(false);
  }
});

test("home explains the inbox", async ({ page }) => {
  await page.goto("/");

  const intro = page.locator(".home-intro");
  await expect(intro).toContainText("Your HN replies, without a password.");
  await expect(intro).toContainText("No password, ads, or third-party analytics");
  await expect(intro.getByRole("link", { name: "Link your username" })).toHaveAttribute(
    "href",
    "/claim"
  );
  await expect(
    intro.getByRole("link", { name: "Already linked? Open your inbox" })
  ).toHaveAttribute("href", "/notifications");
  await expect(intro.getByRole("link", { name: "How it works" })).toHaveAttribute("href", "/about");
  await expect(page.locator("h1.sr-only")).toHaveText("Top stories");
  await expect(page.getByText("Headlines open the original article")).toHaveCount(0);
  await expect(
    page.locator(".site-notice").getByRole("link", { name: "and more" })
  ).toHaveAttribute("href", "/about");
  await expect(
    page.locator(".footer-links").getByRole("link", { name: "Recover access" })
  ).toHaveAttribute("href", "/recover");
  await expect(page.locator('a[href="/waitlist"]')).toHaveCount(0);
});

test("home intro can be dismissed and stays dismissed", async ({ page }) => {
  await page.goto("/");

  const intro = page.locator(".home-intro");
  await expect(intro).toBeVisible();
  await page.getByRole("button", { name: "Dismiss introduction" }).click();
  await expect(intro).toBeHidden();
  await expect(page.locator(".story-list")).toBeVisible();

  await page.reload();
  await expect(intro).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("hackandchat:home-intro-dismissed"))).toBe(
    "1"
  );
});

test("site notice can be dismissed and stays dismissed", async ({ page }) => {
  await page.goto("/");

  const notice = page.locator(".site-notice");
  await expect(notice).toBeVisible();
  await page.getByRole("button", { name: "Dismiss site notice" }).click();
  await expect(notice).toBeHidden();

  await page.reload();
  await expect(notice).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("hackandchat:site-notice-dismissed"))).toBe(
    "1"
  );
});

test("about page explains the product", async ({ page }) => {
  await page.goto("/about");

  await expect(page.locator(".about-page .eyebrow")).toHaveText("About");
  await expect(
    page.getByText("No password. No posting, voting, or submitting. Replies and voting stay on HN")
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "MIT-licensed source" })).toHaveAttribute(
    "href",
    "https://github.com/engineeringstuff/hackernewschat"
  );
});

test("footer links wrap in groups", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  const dmcaNeighbours = await page.locator(".footer-links").evaluate((element) => {
    const links = Array.from(element.querySelectorAll("a"));
    const dmca = links.find((link) => link.textContent?.trim() === "DMCA");
    if (!dmca) {
      return 0;
    }
    const top = dmca.getBoundingClientRect().top;
    return links.filter((link) => Math.abs(link.getBoundingClientRect().top - top) < 2).length;
  });
  expect(dmcaNeighbours).toBeGreaterThan(1);
});

test("320px header stacks actions without wrapping the brand or external mark", async ({
  page
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/");

  const brandBox = await page.locator(".brand").boundingBox();
  const actionsBox = await page.locator(".header-actions").boundingBox();
  const domainBox = await page.locator(".domain").first().boundingBox();

  expect(brandBox).not.toBeNull();
  expect(actionsBox).not.toBeNull();
  expect(domainBox).not.toBeNull();
  expect(brandBox!.height).toBeLessThan(40);
  expect(actionsBox!.y).toBeGreaterThan(brandBox!.y + brandBox!.height - 1);
  expect(domainBox!.height).toBeLessThan(40);
  await expect(page.locator('.header-actions a[aria-label="Source on GitHub"]')).toHaveAttribute(
    "href",
    "https://github.com/engineeringstuff/hackernewschat"
  );
});

test("390px header stacks actions below the brand", async ({ context, page }) => {
  const username = `mobilehead-${crypto.randomUUID().slice(0, 8)}`;
  const seed = await context.request.post(`/api/dev/seed-session?username=${username}&verified=1`);
  expect(seed.ok()).toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  const brandBox = await page.locator(".brand").boundingBox();
  const actionsBox = await page.locator(".header-actions").boundingBox();
  expect(brandBox).not.toBeNull();
  expect(actionsBox).not.toBeNull();
  expect(brandBox!.height).toBeLessThan(40);
  expect(actionsBox!.y).toBeGreaterThan(brandBox!.y + brandBox!.height - 1);
});

test("inbox keeps sign out secondary and settings uses accent checkboxes", async ({
  context,
  page
}) => {
  const username = `uipolish-${crypto.randomUUID().slice(0, 8)}`;
  const seed = await context.request.post(`/api/dev/seed-session?username=${username}&verified=1`);
  expect(seed.ok()).toBeTruthy();

  await page.goto("/notifications");
  const logoutBackground = await page
    .getByRole("button", { name: "Sign out" })
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  const markAllBackground = await page
    .getByRole("button", { name: "Mark all read" })
    .evaluate((element) => getComputedStyle(element).backgroundColor);

  expect(logoutBackground).toBe("rgba(0, 0, 0, 0)");
  expect(markAllBackground).toBe("rgb(45, 212, 191)");

  await page.goto("/settings");
  const checkboxAccent = await page
    .getByRole("checkbox", { name: "Notify me about replies to my comments" })
    .evaluate((element) => getComputedStyle(element).accentColor);
  expect(checkboxAccent).toBe("rgb(45, 212, 191)");
  await expect(
    page.getByText("Push status here is stored on the server for each device.")
  ).toBeVisible();
});

test("pair code placeholder is hidden until minting", async ({ context, page }) => {
  const username = `uipair-${crypto.randomUUID().slice(0, 8)}`;
  const seed = await context.request.post(`/api/dev/seed-session?username=${username}`);
  expect(seed.ok()).toBeTruthy();

  await page.goto("/pair");
  await expect(page.getByRole("heading", { name: "Create a code on this device" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Enter a code on the new device" })).toBeVisible();
  await expect(page.getByLabel("Device code")).toBeVisible();
  await expect(page.getByLabel("Device ID")).toBeVisible();
  await expect(
    page.getByText("The Device ID is the second value shown with the code.")
  ).toBeVisible();

  await expect(page.locator("#pair-code")).toBeHidden();
  await page.getByRole("button", { name: "Create a 6-digit device code" }).click();
  await expect(page.locator("#pair-code")).toBeVisible();
  await expect(page.locator("#pair-code")).toContainText("Device ID:");
});

test("reading mode hides chrome and persists", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  await page.goto("/item?id=4242");
  const toggle = page.locator("#reading-toggle");
  await expect(toggle).toHaveText("Reading mode");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".site-header")).toBeVisible();

  await toggle.click();
  await expect(page.locator("html")).toHaveAttribute("data-reading", "on");
  await expect(toggle).toHaveText("Exit reading mode");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".site-header")).toBeHidden();
  await expect(page.locator(".site-footer")).toBeHidden();

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-reading", "on");
  await expect(page.locator(".site-header")).toBeHidden();
  await expect(page.locator("#reading-toggle")).toHaveText("Exit reading mode");

  await page.keyboard.press("Escape");
  await expect(page.locator("html")).not.toHaveAttribute("data-reading", "on");
  await expect(page.locator(".site-header")).toBeVisible();
  await expect(page.locator("#reading-toggle")).toHaveText("Reading mode");
  await expect(page.locator("#reading-toggle")).toBeFocused();

  await page.keyboard.press("r");
  await expect(page.locator("html")).toHaveAttribute("data-reading", "on");
});

test("reading mode stays usable on mobile", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/item?id=4242");
  await page.locator("#reading-toggle").click();

  await expect(page.locator(".site-header")).toBeHidden();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth
  );
  expect(overflow).toBe(false);

  await page.keyboard.press("Escape");
  await expect(page.locator("#reading-toggle")).toBeFocused();
});

test("top-level comments can be collapsed", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  await page.goto("/item?id=4242");

  const firstComment = page.locator(".comment").first();
  const toggle = firstComment.locator(".comment-toggle").first();
  const body = firstComment.locator(".comment-body").first();
  const replies = firstComment.locator(".comment-replies").first();
  const repliesSummary = replies.locator("summary");

  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(replies).toHaveAttribute("open", "");
  expect(
    await repliesSummary.evaluate((element) => getComputedStyle(element, "::before").content)
  ).toContain("▾");
  await repliesSummary.click();
  await expect(replies).not.toHaveAttribute("open");
  expect(
    await repliesSummary.evaluate((element) => getComputedStyle(element, "::before").content)
  ).toContain("▸");
  await repliesSummary.click();
  await expect(replies).toHaveAttribute("open", "");

  await repliesSummary.focus();
  await page.keyboard.press("Enter");
  await expect(replies).not.toHaveAttribute("open");
  await page.keyboard.press("Enter");
  await expect(replies).toHaveAttribute("open");

  const nested = firstComment.locator(".comment").first();
  await expect(nested.locator(".comment-toggle")).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(body).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(body).toBeVisible();
});

const markerPage = `<!doctype html><html><body><div id="marker"></div><script>document.getElementById("marker").textContent=sessionStorage.getItem("comments-new-after:4242")||"missing";</script></body></html>`;

test("remembers collapsed comments and replies", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  await page.goto("/item?id=4242");

  const toggle = page.locator("#comment-4243 > .comment-meta .comment-toggle");
  const body = page.locator("#comment-4243 > .comment-body");
  const replies = page.locator("#comment-4243 .comment-replies").first();
  const summary = replies.locator("summary");

  await summary.click();
  await expect(replies).not.toHaveAttribute("open");
  await toggle.click();
  await expect(body).toBeHidden();
  await page.reload();

  const reloadedToggle = page.locator("#comment-4243 > .comment-meta .comment-toggle");
  const reloadedBody = page.locator("#comment-4243 > .comment-body");
  await expect(reloadedToggle).toHaveAttribute("aria-expanded", "false");
  await expect(reloadedBody).toBeHidden();
  await reloadedToggle.click();
  await expect(page.locator("#comment-4243 .comment-replies").first()).not.toHaveAttribute("open");

  await page.locator("#comment-4243 .comment-replies").first().locator("summary").click();
  await expect(page.locator("#comment-4243 .comment-replies").first()).toHaveAttribute("open", "");
  await page.reload();
  await expect(page.locator("#comment-4243 .comment-replies").first()).toHaveAttribute("open", "");
});

test("syncs collapsed comments across tabs", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  const second = await context.newPage();
  await page.goto("/item?id=4242");
  await second.goto("/item?id=4242");

  await page.locator("#comment-4243 > .comment-meta .comment-toggle").click();
  await expect(second.locator("#comment-4243 > .comment-body")).toBeHidden();

  await second.close();
});

test("highlights new comments only after they are viewed", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 300 });
  await page.goto("/item?id=4242");
  await page.evaluate(() => sessionStorage.setItem("comments-new-after:4242", "4242"));
  await page.reload();

  const pending = page.locator("#comment-4244");
  await expect(pending).toHaveClass(/comment-new/);
  await page.clock.fastForward(10_000);
  await expect(pending).toHaveClass(/comment-new/);

  await pending.scrollIntoViewIfNeeded();
  await expect(pending).toHaveAttribute("data-highlight-viewed", "true");
  await expect(pending.locator(".new-comment-label")).toHaveText("New comment.");
  await page.clock.fastForward(10_000);
  await expect(pending).not.toHaveClass(/comment-new/, { timeout: 5_000 });

  await page.locator("#reading-toggle").click();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth
  );
  expect(overflow).toBe(false);
});

test("falls back to a fixed highlight timeout without IntersectionObserver", async ({
  context,
  page
}) => {
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  await page.addInitScript(() => {
    delete (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
  });
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 300 });
  await page.goto("/item?id=4242");
  await page.evaluate(() => sessionStorage.setItem("comments-new-after:4242", "4242"));
  await page.reload();

  const highlighted = page.locator("#comment-4243");
  await expect(highlighted).toHaveClass(/comment-new/);
  await page.clock.fastForward(10_000);
  await expect(highlighted).not.toHaveClass(/comment-new/, { timeout: 5_000 });
});

test("ignores a new-comment marker for another story", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  await page.goto("/item?id=4242");
  await page.evaluate(() => sessionStorage.setItem("comments-new-after:9999", "4242"));
  await page.reload();
  await expect(page.locator(".comment-new")).toHaveCount(0);
});

test("uses native share for a story", async ({ browser }) => {
  const context = await browser.newContext();
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: ShareData) => {
        (window as unknown as { __shared?: ShareData }).__shared = data;
      }
    });
  });
  await page.goto("/item?id=4242");

  const share = page.locator("header.page-heading .share-button");
  await expect(share).toBeVisible();
  await share.click();
  const shared = await page.evaluate(
    () => (window as unknown as { __shared?: { url?: string } }).__shared
  );
  expect(shared?.url).toContain("/item?id=4242");

  await context.close();
});

test("share copies a comment permalink", async ({ browser }) => {
  const context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"]
  });
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
  });
  await page.goto("/item?id=4242");

  const share = page.locator("#comment-4243 > .comment-meta .share-button");
  await expect(share).toBeVisible();
  await share.click();
  await expect(share).toHaveText("Copied");
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toContain("/item?id=4243");

  await context.close();
});

test("comment controls stay hidden without JavaScript", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  const page = await context.newPage();
  await page.goto("/item?id=4242");

  await expect(page.locator("#comment-4243 > .comment-meta .comment-toggle")).toBeHidden();
  await expect(page.locator("#comment-4243 > .comment-body")).toBeVisible();
  await expect(page.locator("#comment-4244 > .comment-meta .comment-toggle")).toHaveCount(0);
  await expect(page.locator("header.page-heading .share-button")).toBeHidden();
  await expect(page.locator("#comment-4243 > .comment-meta .share-button")).toBeHidden();
  await context.close();
});

test("load new comments records the scoped marker", async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  const page = await context.newPage();
  await page.clock.install();
  await page.route("**/api/story/4242/meta", (route) =>
    route.fulfill({ json: { id: 4242, missing: false, descendants: 99 } })
  );
  await page.route("**/api/story/4242/comments?since=*", (route) =>
    route.fulfill({
      json: {
        storyId: 4242,
        count: 1,
        truncated: false,
        lastCommentId: 9999,
        total: 99,
        comments: [
          {
            id: 9999,
            createdAt: Math.floor(Date.now() / 1000),
            author: "new",
            text: "new"
          }
        ]
      }
    })
  );
  await page.goto("/item?id=4242");
  const marker = await page.locator("#comments").getAttribute("data-last-comment-id");
  await page.clock.fastForward(120_000);
  const load = page.getByRole("button", { name: "Load new comments" });
  await expect(load).toBeVisible();
  await page.route("**/item?id=4242", (route) =>
    route.fulfill({ contentType: "text/html", body: markerPage })
  );
  await Promise.all([page.waitForNavigation(), load.click()]);
  await expect(page.locator("#marker")).toHaveText(marker ?? "missing");
  await context.close();
});

test("refresh comments does not record a new-comment marker", async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const seed = await context.request.post("/api/dev/seed-item");
  expect(seed.ok()).toBeTruthy();
  const page = await context.newPage();
  await page.clock.install();
  await page.route("**/api/story/4242/meta", (route) =>
    route.fulfill({ json: { id: 4242, missing: false, descendants: 0 } })
  );
  await page.route("**/api/story/4242/comments?summary=1", (route) =>
    route.fulfill({
      status: 200,
      headers: { ETag: '"test"' },
      json: { lastCommentId: 0 }
    })
  );
  await page.goto("/item?id=4242");
  await page.clock.fastForward(240_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.fastForward(240_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.fastForward(360_000);

  const refresh = page.getByRole("button", { name: "Refresh comments" });
  await expect(refresh).toBeVisible();
  await page.route("**/item?id=4242", (route) =>
    route.fulfill({ contentType: "text/html", body: markerPage })
  );
  await Promise.all([page.waitForNavigation(), refresh.click()]);
  await expect(page.locator("#marker")).toHaveText("missing");
  await context.close();
});

test("signed-out users see thread controls and the link prompt", async ({ context, page }) => {
  const item = await context.request.post("/api/dev/seed-item");
  expect(item.ok()).toBeTruthy();

  await page.goto("/item?id=4242");
  const watchToggle = page.locator("#watch-toggle");
  const saveToggle = page.locator("#save-toggle");
  await expect(watchToggle).toBeVisible();
  await expect(saveToggle).toBeVisible();

  await saveToggle.click();
  const dialog = page.locator("#thread-auth-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Link your username");

  await dialog.getByRole("link", { name: "Link your username" }).click();
  await expect(page).toHaveURL(/\/claim/);
});

test("unverified users are sent to the link flow", async ({ context, page }) => {
  const username = `watchun-${crypto.randomUUID().slice(0, 8)}`;
  const seed = await context.request.post(`/api/dev/seed-session?username=${username}`);
  expect(seed.ok()).toBeTruthy();
  const item = await context.request.post("/api/dev/seed-item");
  expect(item.ok()).toBeTruthy();

  await page.goto("/item?id=4242");
  const watchToggle = page.locator("#watch-toggle");
  await expect(watchToggle).toBeVisible();
  await watchToggle.click();
  await expect(page).toHaveURL(/\/claim/);
});

test("watching and saving a thread toggles and appears in settings", async ({ context, page }) => {
  const username = `watchui-${crypto.randomUUID().slice(0, 8)}`;
  const seed = await context.request.post(`/api/dev/seed-session?username=${username}&verified=1`);
  expect(seed.ok()).toBeTruthy();
  const item = await context.request.post("/api/dev/seed-item");
  expect(item.ok()).toBeTruthy();

  await page.goto("/item?id=4242");
  const toggle = page.locator("#watch-toggle");
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveText("Watch thread");

  await toggle.click();
  await expect(toggle).toHaveText("Watching thread");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");

  await page.goto("/settings");
  const section = page.locator("#watched-threads");
  await expect(section).toContainText("Watched threads");
  await expect(section.locator('a[href="/item?id=4242"]')).toBeVisible();

  await section.getByRole("button", { name: "Stop watching" }).click();
  await expect(page).toHaveURL(/\/settings#watched-threads/);
  await expect(section).toContainText("You are not watching any threads");

  await page.goto("/item?id=4242");
  const watchToggle = page.locator("#watch-toggle");
  const saveToggle = page.locator("#save-toggle");
  await expect(watchToggle).toHaveText("Watch thread");
  await expect(saveToggle).toHaveText("Save for later");

  await saveToggle.click();
  await expect(saveToggle).toHaveText("Saved");
  await expect(saveToggle).toHaveAttribute("aria-pressed", "true");

  await page.goto("/settings");
  const savedSection = page.locator("#saved-threads");
  await expect(savedSection).toContainText("Saved for later");
  await expect(savedSection.locator('a[href="/item?id=4242"]')).toBeVisible();

  await savedSection.getByRole("button", { name: "Remove" }).click();
  await expect(page).toHaveURL(/\/settings#saved-threads/);
  await expect(savedSection).toContainText("You have no saved stories");

  await page.goto("/item?id=4242");
  await expect(page.locator("#save-toggle")).toHaveText("Save for later");
});

test("switching between watch and save persists across reloads", async ({ context, page }) => {
  const username = `watchconvert-${crypto.randomUUID().slice(0, 8)}`;
  const seed = await context.request.post(`/api/dev/seed-session?username=${username}&verified=1`);
  expect(seed.ok()).toBeTruthy();
  const item = await context.request.post("/api/dev/seed-item");
  expect(item.ok()).toBeTruthy();

  await page.goto("/item?id=4242");
  const watchToggle = page.locator("#watch-toggle");
  const saveToggle = page.locator("#save-toggle");
  await expect(watchToggle).toHaveText("Watch thread");

  await watchToggle.click();
  await expect(watchToggle).toHaveText("Watching thread");

  await saveToggle.click();
  await expect(saveToggle).toHaveText("Saved");
  await expect(watchToggle).toHaveText("Watch thread");

  await page.reload();
  await expect(saveToggle).toHaveText("Saved");
  await expect(watchToggle).toHaveText("Watch thread");

  await watchToggle.click();
  await expect(watchToggle).toHaveText("Watching thread");
  await expect(saveToggle).toHaveText("Save for later");

  await page.reload();
  await expect(watchToggle).toHaveText("Watching thread");
  await expect(saveToggle).toHaveText("Save for later");
});

test("claiming replaces the form with the verification card", async ({ page }) => {
  await page.route("**/api/claim", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        username: "alice",
        verification: { text: "hackandchat-verify-test-code", token: "test-token" }
      })
    })
  );
  await page.route("**/api/verify/check", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' })
  );

  await page.goto("/claim");
  await page.locator("#claim-username").fill("alice");
  await page.getByRole("button", { name: "Link username" }).click();

  await expect(page.locator("#claim-form")).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Verify your profile");
  await expect(page.locator("#claim-result")).toContainText("Your verification code");
  await expect(page.locator("#claim-result")).toContainText("hackandchat-verify-test-code");
  await expect(page.locator("#verify-check")).toBeVisible();

  await page.locator("#verify-check").click();
  await expect(page.locator("#claim-result")).toContainText("Profile verified");
  await expect(page.locator('#claim-result a[href="/notifications"]')).toBeFocused();
});

test("failed verification stays visible and retryable", async ({ page }) => {
  await page.route("**/api/claim", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        username: "alice",
        verification: { text: "hackandchat-verify-test-code", token: "test-token" }
      })
    })
  );
  await page.route("**/api/verify/check", (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: '{"ok":false}' })
  );

  await page.goto("/claim");
  await page.locator("#claim-username").fill("alice");
  await page.getByRole("button", { name: "Link username" }).click();
  await page.locator("#verify-check").click();

  await expect(page.locator(".verify-error")).toHaveText(
    "The verification text was not found in your profile."
  );
  await expect(page.locator("#verify-check")).toBeVisible();
  await expect(page.locator("#verify-check")).toBeEnabled();
});

test("claim failures show the specific reason", async ({ page }) => {
  await page.route("**/api/claim", (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ error: "turnstile_failed" })
    })
  );

  await page.goto("/claim");
  await page.locator("#claim-username").fill("gringofyx");
  await page.getByRole("button", { name: "Link username" }).click();

  await expect(page.locator("#claim-result")).toContainText("Complete the human check");
  await expect(page.locator("#claim-result")).toContainText("human check did not complete");
});

test("claim verification action is styled", async ({ context, page }) => {
  const username = `uiverify-${crypto.randomUUID().slice(0, 8)}`;
  const seed = await context.request.post(`/api/dev/seed-session?username=${username}`);
  expect(seed.ok()).toBeTruthy();

  await page.goto("/claim");
  await expect(page.getByRole("heading", { name: "Your linked username" })).toBeVisible();
  await expect(page.locator("#claim-form")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "delete this account in Settings" })).toHaveAttribute(
    "href",
    "/settings#purge-account"
  );
  const verify = page.locator("#start-verify");
  await expect(verify).toBeVisible();
  await expect(verify).toHaveClass(/text-button/);
  const background = await verify.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(background).toBe("rgba(0, 0, 0, 0)");
});

test("dark-mode unread badge stands out from the header", async ({ context, page }) => {
  const username = `uidark-${crypto.randomUUID().slice(0, 8)}`;
  const seed = await context.request.post(`/api/dev/seed-session?username=${username}`);
  expect(seed.ok()).toBeTruthy();

  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/notifications");
  const badge = page.locator("#unread-badge");
  await expect(badge).toHaveText("1");

  const badgeBackground = await badge.evaluate(
    (element) => getComputedStyle(element).backgroundColor
  );
  const headerBackground = await page
    .locator(".site-header")
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(badgeBackground).not.toBe(headerBackground);
});

test("signed-in readers do not see the public home pitch", async ({ context, page }) => {
  const username = `uihome-${crypto.randomUUID().slice(0, 8)}`;
  const seed = await context.request.post(`/api/dev/seed-session?username=${username}`);
  expect(seed.ok()).toBeTruthy();

  await page.goto("/");
  await expect(page.locator(".home-intro")).toBeHidden();
});

test("reading columns stay within a consistent measure", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");

  const listWidth = await page
    .locator(".list-page")
    .evaluate((element) => element.getBoundingClientRect().width);
  const introWidth = await page
    .locator(".home-intro")
    .evaluate((element) => element.getBoundingClientRect().width);
  expect(listWidth).toBeLessThanOrEqual(970);
  expect(introWidth).toBeLessThanOrEqual(700);

  await page.goto("/item?id=50689903");
  const threadWidth = await page
    .locator(".thread")
    .evaluate((element) => element.getBoundingClientRect().width);
  const commentWidth = await page
    .locator(".comment-text")
    .first()
    .evaluate((element) => element.getBoundingClientRect().width);
  expect(threadWidth).toBeLessThanOrEqual(700);
  expect(commentWidth).toBeLessThanOrEqual(threadWidth);
});

test("header auth action reflects session and verification state", async ({ context, page }) => {
  const action = page.locator("#auth-action");
  const settings = page.locator("#settings-link");

  await page.goto("/");
  await expect(action).toHaveText("Log in");
  await expect(action).toHaveAttribute("href", "/claim");
  await expect(settings).toBeHidden();

  const unverified = `uiauth-${crypto.randomUUID().slice(0, 8)}`;
  const unverifiedSeed = await context.request.post(`/api/dev/seed-session?username=${unverified}`);
  expect(unverifiedSeed.ok()).toBeTruthy();

  await page.goto("/");
  await expect(action).toHaveText("Get verified");
  await expect(action).toHaveAttribute("href", "/claim");
  await expect(settings).toBeVisible();
  await expect(settings).toHaveAttribute("href", "/settings");

  const verified = `uiauthv-${crypto.randomUUID().slice(0, 8)}`;
  const verifiedSeed = await context.request.post(
    `/api/dev/seed-session?username=${verified}&verified=1`
  );
  expect(verifiedSeed.ok()).toBeTruthy();

  await page.goto("/");
  await expect(action).toHaveText("Add a device");
  await expect(action).toHaveAttribute("href", "/pair");
  await expect(settings).toBeVisible();

  await page.goto("/settings");
  await expect(settings).toBeVisible();
  await expect(settings).toHaveAttribute("aria-current", "page");
});

test("primary buttons have a hover treatment", async ({ context, page }) => {
  const seed = await context.request.post("/api/dev/seed-session?username=hoverbuttons");
  expect(seed.ok()).toBeTruthy();

  await page.goto("/notifications");
  const markAll = page.getByRole("button", { name: "Mark all read" });
  await expect(markAll).toHaveCSS("background-color", "rgb(45, 212, 191)");
  await markAll.hover();
  await expect(markAll).toHaveCSS("background-color", "rgb(32, 196, 177)");
});
