import { expect, test } from "@playwright/test";

test.describe.configure({ mode: "serial", retries: 3 });

test("service worker can display a notification", async ({ context, page }) => {
  const baseURL = String(test.info().project.use.baseURL);
  await context.grantPermissions(["notifications"], {
    origin: new URL(baseURL).origin
  });
  await page.goto("/");

  const permission = await page.evaluate(() => Notification.permission);
  expect(permission).toBe("granted");

  const count = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    await registration.showNotification("hackandchat test", { body: "test" });
    return (await registration.getNotifications()).length;
  });

  expect(count).toBeGreaterThan(0);
});

test("delivers a real push payload through the service worker", async ({ context, page }) => {
  test.slow();
  const origin = new URL(String(test.info().project.use.baseURL)).origin;
  await context.grantPermissions(["notifications"], { origin });

  const cdp = await context.newCDPSession(page);
  const registrations: Array<{
    registrationId: string;
    scopeURL: string;
    isDeleted: boolean;
  }> = [];

  cdp.on("ServiceWorker.workerRegistrationUpdated", (event) => {
    registrations.push(...event.registrations);
  });

  await cdp.send("ServiceWorker.enable");
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    for (const notification of await registration.getNotifications()) {
      notification.close();
    }
  });
  expect(await page.evaluate(() => Notification.permission)).toBe("granted");

  await expect
    .poll(
      () =>
        registrations.find(
          (registration) => !registration.isDeleted && registration.scopeURL.startsWith(origin)
        )?.registrationId
    )
    .toBeTruthy();

  const registration = registrations.find(
    (entry) => !entry.isDeleted && entry.scopeURL.startsWith(origin)
  );
  if (!registration) {
    throw new Error("service worker registration was not reported");
  }

  const readNotifications = () =>
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return (await registration.getNotifications()).map((notification) => ({
        title: notification.title,
        body: notification.body,
        tag: notification.tag,
        data: notification.data
      }));
    });

  const deliverPush = () =>
    cdp.send("ServiceWorker.deliverPushMessage", {
      origin,
      registrationId: registration.registrationId,
      data: JSON.stringify({
        title: "Push title",
        body: "Push body",
        tag: "s1",
        url: "/item?id=1&ref=push&sub=abc&sig=def&exp=123#comment-1"
      })
    });

  await expect
    .poll(
      async () => {
        await deliverPush();
        return readNotifications();
      },
      { timeout: 30_000, intervals: [1_000, 2_000, 5_000] }
    )
    .toEqual([
      {
        title: "Push title",
        body: "Push body",
        tag: "s1",
        data: {
          url: "/item?id=1&ref=push&sub=abc&sig=def&exp=123#comment-1"
        }
      }
    ]);
});
