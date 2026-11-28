// sw-build: v10-s1 policy-bb55e8bbbaa9bee0
import {
  isCacheable,
  isNavigationRequest,
  isPublicRequest,
  notificationClickData,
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

  if (url.searchParams.get("ref") === "push") {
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
    actions: [{ action: "open", title: "Open reply" }],
    data: {
      url: payload.url
    }
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          return client.focus();
        }
      }
      return self.clients.openWindow("/settings");
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const rawTarget = event.notification.data?.url;
  const clickData = notificationClickData(rawTarget, self.location.origin);
  const target = clickData.target;

  event.waitUntil(
    (async () => {
      try {
        if (clickData.click) {
          await fetch("/api/push/click", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(clickData.click)
          });
        }
      } catch {
        // Click attribution is best effort; still open the target.
      }

      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const targetUrl = new URL(target, self.location.origin);
      const storyId = targetUrl.searchParams.get("id");
      const preferred = storyId
        ? clients.find((client) => client.url.includes(`/item?id=${storyId}`))
        : undefined;
      const ordered = preferred
        ? [preferred, ...clients.filter((client) => client !== preferred)]
        : clients;

      for (const client of ordered) {
        if ("focus" in client) {
          try {
            await client.focus();
            if (typeof client.navigate === "function") {
              await client.navigate(target);
              return;
            }
          } catch {
            // Fall through to opening a new window.
          }
        }
      }

      await self.clients.openWindow(target);
    })()
  );
});
