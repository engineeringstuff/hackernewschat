import { PUBLIC_PATHS, PUBLIC_PREFIXES } from "./sw-paths.js";

export function normalizePathname(pathname) {
  let value = pathname;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const decoded = decodeURIComponent(value);
      if (decoded === value) {
        break;
      }
      value = decoded;
    } catch {
      break;
    }
  }

  return value.toLowerCase();
}

export function isPublicRequest(pathname) {
  const normalized = normalizePathname(pathname);

  return (
    PUBLIC_PATHS.has(normalized) ||
    PUBLIC_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))
  );
}

export function isCacheable(response) {
  if (!response.ok || response.headers.has("set-cookie")) {
    return false;
  }

  const cacheControl = (response.headers.get("cache-control") || "").toLowerCase();
  return !cacheControl.includes("no-store") && !cacheControl.includes("private");
}

export function isNavigationRequest(request) {
  return request.mode === "navigate" || request.destination === "document";
}

export function pickNotificationClient(clients, target, origin) {
  try {
    const targetUrl = new URL(target, origin);
    const storyId = targetUrl.searchParams.get("id");
    if (!storyId) {
      return clients[0];
    }
    return (
      clients.find((client) => {
        try {
          const candidate = new URL(client.url);
          return candidate.pathname === "/item" && candidate.searchParams.get("id") === storyId;
        } catch {
          return false;
        }
      }) ?? clients[0]
    );
  } catch {
    return clients[0];
  }
}

export function notificationClickData(raw, origin) {
  const target = cleanNotificationTarget(raw, origin);
  try {
    const url = new URL(raw || "/notifications", origin);
    if (url.searchParams.get("ref") !== "push") {
      return { target, click: null };
    }
    const subscriptionId = Number(url.searchParams.get("sub"));
    const expiresAt = Number(url.searchParams.get("exp"));
    const signature = url.searchParams.get("sig");
    const commentId = Number((url.hash.match(/comment-(\d+)/) || [])[1] || 0);
    const digestId = Number((url.hash.match(/digest-(\d+)/) || [])[1] || 0);
    const storyId = Number(url.searchParams.get("id") || 0);
    if (subscriptionId > 0 && expiresAt > 0 && signature && digestId > 0) {
      return {
        target,
        click: {
          subscriptionId,
          expiresAt,
          signature,
          storyId: 0,
          commentId: digestId,
          digestId
        }
      };
    }
    if (subscriptionId > 0 && expiresAt > 0 && signature && commentId > 0) {
      return {
        target,
        click: { subscriptionId, expiresAt, signature, storyId, commentId }
      };
    }
  } catch {
    // Ignore malformed notification payloads.
  }
  return { target, click: null };
}

export function cleanNotificationTarget(raw, origin) {
  let url;

  try {
    url = new URL(raw || "/notifications", origin);
  } catch {
    return "/notifications";
  }

  if (url.origin !== origin) {
    return "/notifications";
  }

  const allowed =
    url.pathname === "/notifications" ||
    url.pathname === "/item" ||
    url.pathname.startsWith("/item/");

  if (!allowed) {
    return "/notifications";
  }

  for (const key of ["ref", "sub", "sig", "exp", "comment", "digest"]) {
    url.searchParams.delete(key);
  }

  return `${url.pathname}${url.search}${url.hash}`;
}

export function pushActions(payload) {
  return [{ action: "open", title: payload.kind === "topic" ? "Open digest" : "Open reply" }];
}

export function readPushPayload(event) {
  if (!event.data) {
    return {};
  }

  try {
    return event.data.json();
  } catch {
    return {};
  }
}
