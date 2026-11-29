import { expect, test } from "@playwright/test";

test("service worker registers and does not cache private paths", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  await page.goto("/%6Eotifications");

  await page.goto("/item?id=4242&ref=push&sub=1&sig=test&exp=1&comment=1");
  await page.evaluate(() => fetch("/api/story/1/meta"));
  const cachedApiUrls = await page.evaluate(async () => {
    const names = await caches.keys();
    const urls = [];
    for (const name of names) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        urls.push(request.url);
      }
    }
    return urls.filter((url) => url.includes("/api/story"));
  });
  expect(cachedApiUrls).toEqual([]);

  const cachedPushUrls = await page.evaluate(async () => {
    const names = await caches.keys();
    const urls = [];
    for (const name of names) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        urls.push(request.url);
      }
    }
    return urls.filter((url) => url.includes("ref=push"));
  });
  expect(cachedPushUrls).toEqual([]);

  const cacheState = await page.evaluate(async () => {
    const names = await caches.keys();
    const name = names.find((entry) => entry.startsWith("public-"));
    if (!name) {
      return { name: null, urls: [] };
    }

    const cache = await caches.open(name);
    const keys = await cache.keys();
    return {
      name,
      urls: keys.map((request) => new URL(request.url).pathname)
    };
  });

  expect(cacheState.name).toBeTruthy();
  expect(cacheState.urls).not.toContain("/notifications");

  const cached = await page.evaluate(async (name) => {
    const cache = await caches.open(name);
    return {
      encoded: Boolean(await cache.match("/%6Eotifications")),
      direct: Boolean(await cache.match("/notifications")),
      offline: Boolean(await cache.match("/offline"))
    };
  }, cacheState.name as string);

  expect(cached.encoded).toBe(false);
  expect(cached.direct).toBe(false);
  expect(cached.offline).toBe(true);
});
