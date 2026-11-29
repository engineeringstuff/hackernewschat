import { expect, test } from "@playwright/test";

test("dispatches notificationclick attribution without blocking", async ({ context, page }) => {
  let clickBody: Record<string, unknown> | null = null;
  await context.route("**/api/push/click", async (route) => {
    clickBody = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const worker = context.serviceWorkers()[0];
  expect(worker).toBeTruthy();

  await worker!.evaluate(() => {
    const event = new Event("notificationclick");
    Object.defineProperties(event, {
      notification: {
        value: {
          close() {},
          data: {
            url: "/item?id=1&ref=push&sub=7&sig=abc&exp=9999999999&comment=5#comment-5"
          }
        }
      },
      waitUntil: {
        value: (promise: Promise<unknown>) => promise.catch(() => undefined)
      }
    });
    self.dispatchEvent(event);
  });

  await expect.poll(() => clickBody).not.toBeNull();
  expect(clickBody).toMatchObject({
    subscriptionId: 7,
    commentId: 5,
    storyId: 1,
    signature: "abc"
  });
});

test("refreshes a changed push subscription", async ({ context, page }) => {
  let refreshBody: Record<string, unknown> | null = null;
  await context.route("**/api/push/config", (route) =>
    route.fulfill({ json: { publicKey: "public-key" } })
  );
  await context.route("**/api/push/refresh", async (route) => {
    refreshBody = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const worker = context.serviceWorkers()[0];
  expect(worker).toBeTruthy();

  await worker!.evaluate(() => {
    const subscription = {
      endpoint: "https://fcm.googleapis.com/wp/changed",
      toJSON() {
        return {
          endpoint: this.endpoint,
          keys: { p256dh: "A".repeat(87), auth: "B".repeat(22) }
        };
      }
    };
    const event = new Event("pushsubscriptionchange");
    Object.defineProperties(event, {
      newSubscription: { value: subscription },
      waitUntil: { value: (promise: Promise<unknown>) => promise.catch(() => undefined) }
    });
    self.dispatchEvent(event);
  });

  await expect.poll(() => refreshBody).not.toBeNull();
  expect(refreshBody).toMatchObject({
    endpoint: "https://fcm.googleapis.com/wp/changed"
  });
});
