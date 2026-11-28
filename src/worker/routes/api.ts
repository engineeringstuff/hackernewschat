import { Hono } from "hono";
import { RATE_LIMITS, TTL } from "../../shared/config";
import type { AppEnv } from "../../shared/env";
import { fetchItem } from "../../shared/hn";
import { parsePositiveInt } from "../../shared/ids";
import { MAX_LIST_ITEMS } from "../../shared/lists";
import { pushConfigured, vapidKeyPairValid } from "../../shared/push";
import { RENDER_VERSION, SANITIZER_VERSION } from "../../shared/version";
import { normaliseEmail } from "../../shared/waitlist";
import { cacheKey, cachedJson } from "../cache";
import { DEV_ITEM_ID, devStory, devTree } from "../dev-fixtures";
import { refreshListSnapshots } from "../lists";
import { saveWaitlistEmail } from "../waitlist";
import { csrfGuard } from "../middleware";
import { applyPushClick } from "../push";
import { rateLimit } from "../rate-limit";
import { issueSession } from "../identity";

export const api = new Hono<AppEnv>();

api.get("/health", async (c) => {
  c.header("Cache-Control", "no-store");
  const pushConfig = pushConfigured(c.env);
  return c.json({
    ok: true,
    environment: c.env.ENVIRONMENT,
    renderVersion: RENDER_VERSION,
    sanitizerVersion: SANITIZER_VERSION,
    push: {
      configured: pushConfig,
      keyPairValid: pushConfig ? await vapidKeyPairValid(c.env) : false
    },
    now: Date.now()
  });
});

api.post("/push/click", rateLimit("push-click", 60, 60_000), async (c) => {
  c.header("Cache-Control", "no-store");
  const body = await c.req
    .json<{
      subscriptionId?: unknown;
      expiresAt?: unknown;
      signature?: unknown;
      storyId?: unknown;
      commentId?: unknown;
    }>()
    .catch(() => null);
  const subscriptionId = typeof body?.subscriptionId === "number" ? body.subscriptionId : null;
  const expiresAt = typeof body?.expiresAt === "number" ? body.expiresAt : null;
  const signature = typeof body?.signature === "string" ? body.signature : null;
  const commentId = typeof body?.commentId === "number" ? body.commentId : null;
  const storyId = typeof body?.storyId === "number" && body.storyId > 0 ? body.storyId : null;

  if (
    !Number.isSafeInteger(subscriptionId) ||
    subscriptionId === null ||
    subscriptionId <= 0 ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt === null ||
    expiresAt <= 0 ||
    !signature ||
    !Number.isSafeInteger(commentId) ||
    commentId === null ||
    commentId <= 0
  ) {
    return c.json({ error: "invalid_click" }, 400);
  }

  const ok = await applyPushClick(c.env, {
    subscriptionId,
    expiresAt,
    signature,
    storyId,
    commentId
  }).catch(() => false);
  return c.json({ ok });
});

api.get(
  "/story/:id/meta",
  rateLimit("meta", RATE_LIMITS.meta.limit, RATE_LIMITS.meta.windowMs),
  async (c) => {
    const id = parsePositiveInt(c.req.param("id"));
    if (id === null) {
      return c.json({ error: "invalid_id" }, 400);
    }

    const meta = await cachedJson(cacheKey("meta", id), TTL.meta, async () => {
      const item = await fetchItem(c.env, id);

      if (!item) {
        return {
          id,
          missing: true,
          title: null,
          type: null,
          descendants: 0
        };
      }

      return {
        id,
        missing: false,
        title: item.title ?? null,
        type: item.type ?? null,
        descendants: item.descendants ?? 0
      };
    });

    c.header("Cache-Control", `public, max-age=${TTL.meta}`);
    return c.json(meta);
  }
);

api.get(
  "/story/:id/comments",
  rateLimit("comments", RATE_LIMITS.comments.limit, RATE_LIMITS.comments.windowMs),
  (c) => {
    c.header("X-Robots-Tag", "noindex, nofollow");
    return c.json({ error: "not_implemented" }, 501);
  }
);

api.post(
  "/waitlist",
  rateLimit("waitlist", RATE_LIMITS.waitlist.limit, RATE_LIMITS.waitlist.windowMs),
  csrfGuard,
  async (c) => {
    const body = await c.req.json<{ email?: unknown }>().catch(() => null);
    const email = normaliseEmail(body?.email);

    if (!email) {
      return c.json({ error: "invalid_email" }, 400);
    }

    await saveWaitlistEmail(c.env, email);
    return c.json({ ok: true });
  }
);

api.post("/dev/refresh-lists", async (c) => {
  if (c.env.ENVIRONMENT !== "development") {
    return c.json({ error: "not_found" }, 404);
  }

  const requested = parsePositiveInt(c.req.query("limit"));
  const limit = Math.min(requested ?? 60, MAX_LIST_ITEMS);
  const counts = await refreshListSnapshots(c.env, limit);

  return c.json({ ok: true, counts });
});

api.post("/dev/seed-item", async (c) => {
  if (c.env.ENVIRONMENT !== "development") {
    return c.json({ error: "not_found" }, 404);
  }

  const headers = {
    "content-type": "application/json",
    "cache-control": "public, max-age=86400",
    "x-cached-at": String(Date.now())
  };

  await caches.default.put(
    cacheKey("tree", DEV_ITEM_ID),
    new Response(JSON.stringify(devTree), { headers })
  );
  await caches.default.put(
    cacheKey("item-story", DEV_ITEM_ID),
    new Response(JSON.stringify(devStory), { headers })
  );

  return c.json({ ok: true, id: DEV_ITEM_ID });
});

api.post("/dev/seed-session", async (c) => {
  if (c.env.ENVIRONMENT !== "development") {
    return c.json({ error: "not_found" }, 404);
  }

  const requested = c.req.query("username") ?? "devuser";
  const username = /^[a-z0-9-]{3,32}$/.test(requested) ? requested : "devuser";
  const now = Math.floor(Date.now() / 1000);

  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since) VALUES (?, ?, ?) ON CONFLICT(username) DO NOTHING"
    ).bind(username, now, now),
    c.env.DB.prepare(
      `INSERT INTO notifications
         (username, comment_id, story_id, parent_id, author, story_title, snippet, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(username, comment_id) DO UPDATE SET
         read_at = NULL,
         dismissed_at = NULL,
         created_at = excluded.created_at`
    ).bind(username, 990001, 1, 1, "dev-author", "Dev story", "Dev reply", now),
    c.env.DB.prepare("DELETE FROM rate_events WHERE key LIKE 'pair:%'")
  ]);

  await issueSession(c, username, "Playwright inbox test");
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, username });
});

api.post("/abuse", csrfGuard, (c) => c.json({ error: "not_implemented" }, 501));
