// sw-build: v8-s1 policy-a5af54e0514a47c5
import {
  cleanNotificationTarget,
  isCacheable,
  isNavigationRequest,
  isPublicRequest,
  readPushPayload
} from "./sw-policy.js";
import { APP_VERSION } from "./sw-version.js";

const PUBLIC_CACHE = `public-${APP_VERSION}`;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(PUBLIC_CACHE)
      .then((cache) =>
        cache.addAll([
          "/styles.css",
          "/offline",
          "/manifest.webmanifest",
          "/icon.svg",
          "/icon-192.png",
          "/icon-512.png",
          "/favicon-32.png",
          "/apple-touch-icon.png"
        ])
      )
      .catch(() => undefined)
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== PUBLIC_CACHE).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }

  if (!isPublicRequest(url.pathname)) {
    return;
  }

  event.respondWith(staleWhileRevalidate(event, request));
});

function staleWhileRevalidate(event, request) {
  const cachePromise = caches.open(PUBLIC_CACHE);
  const update = cachePromise.then(async (cache) => {
    const response = await fetch(request).catch(() => undefined);

    if (response && isCacheable(response)) {
      await cache.put(request, response.clone()).catch(() => undefined);
    }

    return response;
  });

  event.waitUntil(update.then(() => undefined).catch(() => undefined));

  return cachePromise
    .then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) {
        return cached;
      }

      const response = await update;
      if (response) {
        return response;
      }

      if (isNavigationRequest(request)) {
        return (await cache.match("/offline")) ?? Response.error();
      }

      return Response.error();
    })
    .catch(() => fetch(request));
}

self.addEventListener("push", (event) => {
  const payload = readPushPayload(event);
  const title = payload.title || "New reply";
  const options = {
    body: payload.body || "",
    tag: payload.tag,
    renotify: false,
    data: {
      url: cleanNotificationTarget(payload.url, self.location.origin)
    }
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const target = cleanNotificationTarget(event.notification.data?.url, self.location.origin);

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });

      for (const client of clients) {
        if ("focus" in client) {
          await client.focus();
          await client.navigate(target);
          return;
        }
      }

      await self.clients.openWindow(target);
    })()
  );
});
