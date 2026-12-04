import { Hono } from "hono";
import { RATE_LIMITS, TTL } from "../../shared/config";
import type { AppEnv } from "../../shared/env";
import { fetchItem, fetchTree, TreeTooLargeError } from "../../shared/hn";
import { parsePositiveInt } from "../../shared/ids";
import { MAX_LIST_ITEMS } from "../../shared/lists";
import { pushConfigured, vapidFingerprint, vapidKeyPairValid } from "../../shared/push";
import { TOPICS, TOPIC_MODEL, topicConfigRevision } from "../../shared/topics";
import { loadTopicMetrics } from "../topics/metrics";
import { RENDER_VERSION, SANITIZER_VERSION } from "../../shared/version";
import { cacheKey, cachedJson, cachedResponse } from "../cache";
import { DEV_ITEM_ID, devStory, devTree } from "../dev-fixtures";
import { buildCommentTree, commentsEtag, flattenComments, serializeComment } from "../comments";
import { refreshListSnapshots } from "../lists";
import { csrfGuard } from "../middleware";
import { applyPushClick } from "../push";
import { rateLimit } from "../rate-limit";
import { clientIp, consumeDailyLimit } from "../abuse";
import { recordLiveMetrics } from "../live-metrics";
import { issueSession } from "../identity";

export const api = new Hono<AppEnv>();

api.get("/push/config", (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({
    publicKey: pushConfigured(c.env) ? c.env.VAPID_PUBLIC_KEY : null
  });
});

api.get("/health", rateLimit("health", 120, 60_000), async (c) => {
  c.header("Cache-Control", "no-store");
  const pushConfig = pushConfigured(c.env);
  const showDetails = Boolean(
    c.env.HEALTH_TOKEN && c.req.header("x-health-token") === c.env.HEALTH_TOKEN
  );
  const topicMetrics = showDetails ? await loadTopicMetrics(c.env) : null;
  return c.json({
    ok: true,
    environment: c.env.ENVIRONMENT,
    renderVersion: RENDER_VERSION,
    sanitizerVersion: SANITIZER_VERSION,
    push: {
      configured: pushConfig,
      keyPairValid: pushConfig ? await vapidKeyPairValid(c.env) : false
    },
    topics: {
      enabled: c.env.TOPIC_CLASSIFY_ENABLED === "1",
      classifier: c.env.TOPIC_CLASSIFIER === "keywords" ? "keywords" : "jev",
      keyPresent: Boolean(c.env.TYPESAFE_API_KEY),
      taxonomy: TOPICS.length,
      ...(showDetails && topicMetrics
        ? {
            lastClassificationAt: topicMetrics.lastClassificationAt,
            scoreRevision: topicMetrics.scoreRevision,
            jev: {
              requests: topicMetrics.jevRequests,
              inputTokens: topicMetrics.jevInputTokens,
              outputTokens: topicMetrics.jevOutputTokens,
              today: {
                requests: topicMetrics.jevTodayRequests,
                inputTokens: topicMetrics.jevTodayInputTokens,
                outputTokens: topicMetrics.jevTodayOutputTokens
              },
              circuitOpenUntil: topicMetrics.circuitOpenUntil
            }
          }
        : {})
    },
    buildSha: c.env.BUILD_SHA ?? null,
    now: Date.now()
  });
});

api.post(
  "/push/click",
  async (c, next) => {
    if (c.req.header("x-push-click") !== "1") {
      return c.json({ error: "invalid_click" }, 403);
    }
    await next();
  },
  rateLimit("push-click", 60, 60_000),
  async (c) => {
    c.header("Cache-Control", "no-store");
    const body = await c.req
      .json<{
        subscriptionId?: unknown;
        expiresAt?: unknown;
        signature?: unknown;
        storyId?: unknown;
        commentId?: unknown;
        digestId?: unknown;
      }>()
      .catch(() => null);
    const subscriptionId = typeof body?.subscriptionId === "number" ? body.subscriptionId : null;
    const expiresAt = typeof body?.expiresAt === "number" ? body.expiresAt : null;
    const signature = typeof body?.signature === "string" ? body.signature : null;
    const commentId = typeof body?.commentId === "number" ? body.commentId : null;
    const storyId = typeof body?.storyId === "number" && body.storyId > 0 ? body.storyId : null;
    const digestId = typeof body?.digestId === "number" ? body.digestId : null;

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
      commentId <= 0 ||
      (digestId !== null &&
        (!Number.isSafeInteger(digestId) || digestId <= 0 || digestId !== commentId))
    ) {
      return c.json({ error: "invalid_click" }, 400);
    }

    const ok = await applyPushClick(c.env, {
      subscriptionId,
      expiresAt,
      signature,
      storyId,
      commentId,
      digestId: digestId ?? undefined,
      kind: digestId ? "topic" : "reply"
    }).catch(() => false);
    return c.json({ ok });
  }
);

api.get(
  "/story/:id/meta",
  rateLimit("meta", RATE_LIMITS.meta.limit, RATE_LIMITS.meta.windowMs),
  async (c) => {
    const id = parsePositiveInt(c.req.param("id"));
    if (id === null) {
      return c.json({ error: "invalid_id" }, 400);
    }

    const meta = await cachedJson(cacheKey(c.env.ENVIRONMENT, "meta", id), TTL.meta, async () => {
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

    c.header("Cache-Control", "no-store");
    return c.json(meta);
  }
);

api.get(
  "/story/:id/comments",
  rateLimit("comments", RATE_LIMITS.comments.limit, RATE_LIMITS.comments.windowMs),
  async (c) => {
    c.header("X-Robots-Tag", "noindex, nofollow");
    const id = parsePositiveInt(c.req.param("id"));
    if (id === null) {
      return c.json({ error: "invalid_id" }, 400);
    }

    const sinceRaw = c.req.query("since");
    const since =
      sinceRaw === undefined
        ? null
        : /^\d+$/.test(sinceRaw) && Number.isSafeInteger(Number(sinceRaw))
          ? Number(sinceRaw)
          : null;
    if (sinceRaw !== undefined && since === null) {
      return c.json({ error: "invalid_since" }, 400);
    }

    const sinceTimeRaw = c.req.query("sinceTime");
    const sinceTime =
      sinceTimeRaw === undefined
        ? null
        : /^\d+$/.test(sinceTimeRaw) && Number.isSafeInteger(Number(sinceTimeRaw))
          ? Number(sinceTimeRaw)
          : null;
    if (sinceTimeRaw !== undefined && sinceTime === null) {
      return c.json({ error: "invalid_since_time" }, 400);
    }

    const loadComments = async (): Promise<Response> => {
      let tree;
      try {
        tree = await cachedJson(cacheKey(c.env.ENVIRONMENT, "tree", id), TTL.tree, () =>
          fetchTree(c.env, id)
        );
      } catch (error) {
        if (error instanceof TreeTooLargeError) {
          return new Response(JSON.stringify({ error: "tree_too_large" }), {
            status: 413,
            headers: { "content-type": "application/json; charset=utf-8" }
          });
        }
        throw error;
      }

      if (!tree) {
        return new Response(JSON.stringify({ error: "not_found" }), {
          status: 404,
          headers: { "content-type": "application/json; charset=utf-8" }
        });
      }

      const comments = buildCommentTree(tree);
      const allComments = flattenComments(comments);
      const maxId = allComments.reduce((max, comment) => Math.max(max, comment.id), 0);
      const maxCreatedAt = allComments.reduce(
        (max, comment) => Math.max(max, comment.createdAt),
        0
      );
      const etag = await commentsEtag(id, comments);

      return new Response(
        JSON.stringify({
          storyId: id,
          total: comments.total,
          truncated: comments.truncated,
          lastCommentId: maxId,
          lastCommentCreatedAt: maxCreatedAt,
          comments: allComments.map(serializeComment)
        }),
        {
          headers: {
            "content-type": "application/json; charset=utf-8",
            ETag: etag
          }
        }
      );
    };

    const cached = await cachedResponse(
      cacheKey(c.env.ENVIRONMENT, "comments-payload", id),
      TTL.tree,
      loadComments,
      since === null ? c.req.raw : undefined
    );

    const withRobots = (response: Response): Response => {
      const headers = new Headers(response.headers);
      headers.set("X-Robots-Tag", "noindex, nofollow");
      return new Response(response.body, { status: response.status, headers });
    };

    if (cached.status === 304) {
      if (c.req.query("summary") === "1") {
        return new Response(null, {
          status: 304,
          headers: { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" }
        });
      }
      return withRobots(cached);
    }
    if (!cached.ok) {
      return withRobots(cached);
    }

    const payload = (await cached.json()) as {
      storyId: number;
      total: number;
      truncated: boolean;
      lastCommentId: number;
      lastCommentCreatedAt: number;
      comments: ReturnType<typeof serializeComment>[];
    };

    if (c.req.query("summary") === "1") {
      return new Response(
        JSON.stringify({
          storyId: id,
          total: payload.total,
          truncated: payload.truncated,
          lastCommentId: payload.lastCommentId,
          lastCommentCreatedAt: payload.lastCommentCreatedAt
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "x-robots-tag": "noindex, nofollow",
            ETag: cached.headers.get("ETag") ?? ""
          }
        }
      );
    }

    if (since !== null) {
      const overlapSince = sinceTime === null ? null : sinceTime - 30;
      const newComments = payload.comments
        .filter(
          (comment) =>
            comment.id > since || (overlapSince !== null && comment.createdAt >= overlapSince)
        )
        .sort((left, right) => left.id - right.id);
      const limited = newComments.slice(0, 200);
      const lastReturned = limited[limited.length - 1];
      c.header("Cache-Control", "no-store");
      return c.json({
        storyId: id,
        since,
        sinceTime,
        count: limited.length,
        truncated: newComments.length > limited.length,
        treeTruncated: payload.truncated,
        lastCommentId: Math.max(since, lastReturned?.id ?? since),
        lastCommentCreatedAt: Math.max(sinceTime ?? 0, lastReturned?.createdAt ?? sinceTime ?? 0),
        treeLastCommentId: payload.lastCommentId,
        total: payload.total,
        comments: limited
      });
    }

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": cached.headers.get("Cache-Control") ?? `public, max-age=${TTL.tree}`,
        "x-robots-tag": "noindex, nofollow",
        ETag: cached.headers.get("ETag") ?? ""
      }
    });
  }
);

api.all("/waitlist", (c) => c.json({ error: "waitlist_closed" }, 410));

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
    cacheKey(c.env.ENVIRONMENT, "tree", DEV_ITEM_ID),
    new Response(JSON.stringify(devTree), { headers })
  );
  await caches.default.put(
    cacheKey(c.env.ENVIRONMENT, "item-story", DEV_ITEM_ID),
    new Response(JSON.stringify(devStory), { headers })
  );

  return c.json({ ok: true, id: DEV_ITEM_ID });
});

api.post("/dev/seed-topic", async (c) => {
  if (c.env.ENVIRONMENT !== "development") {
    return c.json({ error: "not_found" }, 404);
  }

  const requested = c.req.query("username") ?? "devuser";
  const username = /^[a-z0-9-]{3,32}$/.test(requested) ? requested : "devuser";
  const now = Math.floor(Date.now() / 1000);
  const ai = TOPICS.find((topic) => topic.id === "ai");
  if (!ai) {
    return c.json({ error: "missing_topic" }, 500);
  }

  const existing = await c.env.LISTS.get("lists/topstories.json");
  const snapshot = existing
    ? ((await existing.json()) as {
        generatedAt?: number;
        items?: Array<{
          id: number;
          title: string;
          url?: string;
          by?: string;
          score?: number;
          descendants?: number;
        }>;
      })
    : null;
  const item = snapshot?.items?.[0] ?? {
    id: 900001,
    title: "AI E2E story",
    url: "https://example.com/ai-e2e",
    by: "pg",
    score: 1,
    descendants: 0
  };
  if (!snapshot?.items?.length) {
    await c.env.LISTS.put(
      "lists/topstories.json",
      JSON.stringify({ generatedAt: now, items: [item] })
    );
    await caches.default.delete(cacheKey(c.env.ENVIRONMENT, "snapshot", "topstories"));
  }

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO story_page1
         (story_id, first_page1_at, is_page1, title, url, author, suppress_fanout)
       VALUES (?, ?, 1, ?, ?, ?, 0)
       ON CONFLICT(story_id) DO UPDATE SET
         is_page1 = 1,
         title = excluded.title,
         url = excluded.url,
         suppress_fanout = 0`
    ).bind(item.id, now, item.title, item.url ?? null, item.by ?? "pg"),
    c.env.DB.prepare(
      `INSERT INTO story_topic_scores
         (story_id, topic_id, score, model, topic_revision, classified_at)
       VALUES (?, 'ai', 0.9, ?, ?, ?)
       ON CONFLICT(story_id, topic_id) DO UPDATE SET
         score = excluded.score,
         model = excluded.model,
         topic_revision = excluded.topic_revision,
         classified_at = excluded.classified_at`
    ).bind(item.id, TOPIC_MODEL, ai.revision, now),
    c.env.DB.prepare(
      "INSERT OR IGNORE INTO topic_subscriptions (username, topic_id) VALUES (?, 'ai')"
    ).bind(username),
    c.env.DB.prepare("DELETE FROM topic_digest_items WHERE username = ?").bind(username),
    c.env.DB.prepare("DELETE FROM topic_digests WHERE username = ?").bind(username)
  ]);

  const digest = await c.env.DB.prepare(
    `INSERT INTO topic_digests (username, window_start, story_count, created_at)
     VALUES (?, ?, 1, ?) RETURNING id`
  )
    .bind(username, now, now)
    .first<{ id: number }>();
  await c.env.DB.prepare(
    `INSERT INTO topic_digest_items
       (digest_id, username, story_id, topic_id, topic_label, score,
        story_title, story_url, story_author, rank)
     VALUES (?, ?, ?, 'ai', 'AI', 0.9, ?, ?, ?, 0)`
  )
    .bind(digest?.id, username, item.id, item.title, item.url ?? null, item.by ?? "pg")
    .run();

  try {
    const origin = new URL(c.req.url).origin;
    const revision = topicConfigRevision(c.env);
    await caches.default.delete(
      cacheKey(c.env.ENVIRONMENT, "html", origin, "topics-index", 1, revision)
    );
    await caches.default.delete(
      cacheKey(c.env.ENVIRONMENT, "html", origin, "topic:ai", 1, revision)
    );
    await caches.default.delete(
      cacheKey(c.env.ENVIRONMENT, "html", origin, "list:topstories:home", 1, revision)
    );
    await caches.default.delete(
      cacheKey(c.env.ENVIRONMENT, "html", origin, "list:topstories:news", 1, revision)
    );
  } catch {
    // The dev seed remains usable if the optional cache purge cannot derive config.
  }

  return c.json({ ok: true, storyId: item.id, title: item.title, url: item.url ?? null });
});

api.post("/dev/seed-session", async (c) => {
  if (c.env.ENVIRONMENT !== "development") {
    return c.json({ error: "not_found" }, 404);
  }

  const requested = c.req.query("username") ?? "devuser";
  const username = /^[a-z0-9-]{3,32}$/.test(requested) ? requested : "devuser";
  const demo = c.req.query("demo") === "1";
  const author = demo ? "demo_alice" : "dev-author";
  const storyTitle = demo ? "Ask Hack and Chat: what are you building?" : "Dev story";
  const snippet = demo ? "We use a small Postgres cluster and a lot of boring code." : "Dev reply";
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
    ).bind(username, 990001, 1, 1, author, storyTitle, snippet, now),
    c.env.DB.prepare("DELETE FROM rate_events WHERE key LIKE 'pair:%'"),
    c.env.DB.prepare("DELETE FROM cap_counters WHERE kind = 'push_test_hour'")
  ]);

  if (c.req.query("verified") === "1") {
    await c.env.DB.prepare("UPDATE claims SET verified_at = ? WHERE username = ?")
      .bind(now, username)
      .run();
  }

  await issueSession(c, username, "Playwright inbox test");
  if (c.req.query("push") === "1") {
    const token = await c.env.DB.prepare(
      "SELECT device_id FROM claim_tokens WHERE username = ? ORDER BY rowid DESC LIMIT 1"
    )
      .bind(username)
      .first<{ device_id: string }>();
    if (token) {
      await c.env.DB.prepare(
        `INSERT INTO push_subs
           (username, device_id, endpoint, p256dh, auth, vapid_fingerprint)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(username, endpoint) DO UPDATE SET
           device_id = excluded.device_id,
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           vapid_fingerprint = excluded.vapid_fingerprint,
           disabled_at = NULL`
      )
        .bind(
          username,
          token.device_id,
          `https://fcm.googleapis.com/wp/dev-${username}`,
          "BNnGfcajj19zV0NaaUh0pPUJfM8AWsZWbluHgeleobiOdO0KUiKT4JbDd_4zAq_7Q6R0r17mZJnlCw01w5r3gNw",
          "r5x_P7WsKVia5oO5irSRbg",
          await vapidFingerprint(c.env)
        )
        .run();
    }
  }
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, username });
});

api.post("/live/metrics", rateLimit("live-metrics", 120, 60_000), async (c) => {
  const origin = c.req.header("origin");
  if (origin !== new URL(c.req.url).origin) {
    return c.json({ error: "origin_mismatch" }, 403);
  }
  if (!(await consumeDailyLimit(c.env, `live:metrics:ip:${clientIp(c)}`, 500))) {
    return c.json({ error: "rate_limited" }, 429);
  }
  const body = await c.req.json<{ events?: unknown }>().catch(() => null);
  if (!Array.isArray(body?.events)) {
    return c.json({ error: "invalid_metrics" }, 400);
  }
  const accepted = await recordLiveMetrics(c.env, body.events as never[]);
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, accepted });
});

api.post("/abuse", csrfGuard, (c) => c.json({ error: "not_implemented" }, 501));
