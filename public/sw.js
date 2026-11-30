// sw-build: v65-s1 policy-a0fa6f8884ace7a0
import {
  isCacheable,
  isNavigationRequest,
  isPublicRequest,
  notificationClickData,
  pickNotificationClient,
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

  if (url.searchParams.get("ref") === "push" || request.cache === "no-store") {
    return;
  }

  event.respondWith(
    isNavigationRequest(request)
      ? networkFirst(event, request)
      : staleWhileRevalidate(event, request)
  );
});

function networkFirst(event, request) {
  const cachePromise = caches.open(PUBLIC_CACHE);
  const network = fetch(request)
    .then(async (response) => {
      if (isCacheable(response)) {
        const cache = await cachePromise;
        await cache.put(request, response.clone()).catch(() => undefined);
      }
      return response;
    })
    .catch(() => undefined);

  return network.then(async (response) => {
    if (response) {
      return response;
    }
    const cache = await cachePromise;
    return (await cache.match(request)) ?? (await cache.match("/offline")) ?? Response.error();
  });
}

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

function decodePublicKey(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const decoded = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
  return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
}

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const configResponse = await fetch("/api/push/config", { cache: "no-store" });
        const config = await configResponse.json();
        if (!config.publicKey) {
          throw new Error("push_not_configured");
        }
        const subscription =
          event.newSubscription ||
          (await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: decodePublicKey(config.publicKey)
          }));
        const json = subscription.toJSON();
        const response = await fetch("/api/push/refresh", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "x-push-refresh": "1"
          },
          body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys })
        });
        if (response.ok) {
          return;
        }
      } catch {
        // Fall through to settings so the user can re-enable manually.
      }

      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clients) {
        try {
          await client.focus();
          if (typeof client.navigate === "function") {
            await client.navigate("/settings");
            return;
          }
        } catch {
          // Try the next client or open a new settings window.
        }
      }
      return self.clients.openWindow("/settings");
    })()
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const rawTarget = event.notification.data?.url;
  const clickData = notificationClickData(rawTarget, self.location.origin);
  const target = clickData.target;

  event.waitUntil(
    (async () => {
      if (!clickData.click) {
        return;
      }
      try {
        await fetch("/api/push/click", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-push-click": "1"
          },
          body: JSON.stringify(clickData.click),
          signal: AbortSignal.timeout(2_000)
        });
      } catch {
        // Click attribution is best effort.
      }
    })()
  );

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const preferred = pickNotificationClient(clients, target, self.location.origin);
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
