import { Hono } from "hono";
import type { Context } from "hono";
import { RATE_LIMITS, SAVED, TOPIC, WATCH } from "../../shared/config";
import type { AppEnv } from "../../shared/env";
import { fetchItem } from "../../shared/hn";
import { loadTopicConfig, TOPICS } from "../../shared/topics";
import { normalizeMuteAuthor, parsePreferences, serializePreferences } from "../../shared/prefs";
import {
  PUSH_MAX_SUBSCRIPTIONS_PER_USER,
  PUSH_VAPID_VERSION,
  pushConfigured,
  vapidFingerprint,
  vapidKeyPairValid,
  validatePushEndpoint,
  validatePushKeys
} from "../../shared/push";
import { enqueueTestPush } from "../../ticker/push";
import { getSession, clearSessionCookies } from "../identity";
import { getUnreadCount } from "../inbox";
import { rateLimit } from "../rate-limit";
import { csrfGuard, csrfTokenGuard, privateNoStore } from "../middleware";

const TOPIC_EXPORT_LIMIT = 1000;

export const account = new Hono<AppEnv>();

account.use("*", privateNoStore, csrfGuard, async (c, next) => {
  if (c.req.path.endsWith("/push/refresh")) {
    return next();
  }
  return csrfTokenGuard(c, next);
});

function parseIds(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [...new Set(value)]
    .filter((entry): entry is number => Number.isSafeInteger(entry) && entry > 0)
    .slice(0, 90);
}

async function withSession(
  c: Context<AppEnv>
): Promise<{ username: string; deviceId: string; verifiedAt: number | null } | Response> {
  const session = await getSession(c);
  if (!session) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return {
    username: session.username,
    deviceId: session.deviceId,
    verifiedAt: session.verifiedAt
  };
}

async function pushReady(env: AppEnv["Bindings"]): Promise<boolean> {
  return pushConfigured(env) && vapidKeyPairValid(env);
}

account.get("/session", async (c) => {
  const session = await getSession(c);
  c.header("Cache-Control", "no-store");
  if (!session) {
    return c.json({ user: null, unread: 0 });
  }

  return c.json({
    user: {
      username: session.username,
      verified: session.verifiedAt !== null
    },
    unread: await getUnreadCount(c.env, session.username)
  });
});

account.get("/watch/status", async (c) => {
  const storyId = Number(c.req.query("storyId"));
  if (!Number.isSafeInteger(storyId) || storyId <= 0) {
    return c.json({ error: "invalid_story" }, 400);
  }

  const session = await getSession(c);
  if (!session || session.verifiedAt === null) {
    return c.json({ verified: false, watching: false, saved: false });
  }

  const now = Math.floor(Date.now() / 1000);
  const [watching, saved] = await Promise.all([
    c.env.DB.prepare(
      "SELECT 1 AS present FROM watched_stories WHERE username = ? AND story_id = ? AND expires_at > ?"
    )
      .bind(session.username, storyId, now)
      .first<{ present: number }>(),
    c.env.DB.prepare("SELECT 1 AS present FROM saved_stories WHERE username = ? AND story_id = ?")
      .bind(session.username, storyId)
      .first<{ present: number }>()
  ]);

  return c.json({
    verified: true,
    watching: Boolean(watching),
    saved: Boolean(saved)
  });
});

account.post(
  "/watch",
  rateLimit("account", RATE_LIMITS.account.limit, RATE_LIMITS.account.windowMs),
  async (c) => {
    const session = await withSession(c);
    if (session instanceof Response) {
      return session;
    }
    if (session.verifiedAt === null) {
      return c.json({ error: "verification_required" }, 403);
    }

    const body = await c.req.json<{ storyId?: unknown; mode?: unknown }>().catch(() => null);
    const storyId =
      typeof body?.storyId === "number" && Number.isSafeInteger(body.storyId) && body.storyId > 0
        ? body.storyId
        : null;
    if (!storyId) {
      return c.json({ error: "invalid_story" }, 400);
    }
    const mode = body?.mode === undefined ? "watch" : body.mode;
    if (mode !== "watch" && mode !== "saved") {
      return c.json({ error: "invalid_mode" }, 400);
    }

    const now = Math.floor(Date.now() / 1000);

    let story;
    try {
      story = await fetchItem(c.env, storyId);
    } catch {
      return c.json({ error: "story_unavailable" }, 502);
    }
    if (!story || story.dead || story.deleted) {
      return c.json({ error: "story_unavailable" }, 404);
    }

    if (mode === "saved") {
      const results = await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO saved_stories (username, story_id, story_title, created_at)
           SELECT ?, ?, ?, ?
            WHERE EXISTS (
                    SELECT 1 FROM saved_stories WHERE username = ? AND story_id = ?
                  )
               OR (
                    SELECT COUNT(*) FROM saved_stories WHERE username = ?
                  ) < ?
           ON CONFLICT(username, story_id) DO UPDATE SET
             story_title = COALESCE(excluded.story_title, saved_stories.story_title)
           RETURNING story_id`
        ).bind(
          session.username,
          storyId,
          story.title ?? null,
          now,
          session.username,
          storyId,
          session.username,
          SAVED.maxPerUser
        ),
        c.env.DB.prepare(
          `DELETE FROM watched_stories
            WHERE username = ? AND story_id = ?
              AND EXISTS (SELECT 1 FROM saved_stories WHERE username = ? AND story_id = ?)`
        ).bind(session.username, storyId, session.username, storyId),
        c.env.DB.prepare(
          `DELETE FROM watch_pending
            WHERE username = ? AND story_id = ?
              AND EXISTS (SELECT 1 FROM saved_stories WHERE username = ? AND story_id = ?)`
        ).bind(session.username, storyId, session.username, storyId)
      ]);

      if (!results[0]?.results?.length) {
        return c.json({ error: "saved_limit" }, 409);
      }

      return c.json({ ok: true, watching: false, saved: true });
    }

    const results = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
         SELECT ?, ?, ?, ?, ?
          WHERE EXISTS (
                  SELECT 1 FROM watched_stories WHERE username = ? AND story_id = ?
                )
             OR (
                  SELECT COUNT(*) FROM watched_stories
                   WHERE username = ? AND expires_at > ?
                ) < ?
         ON CONFLICT(username, story_id) DO UPDATE SET
           story_title = COALESCE(excluded.story_title, watched_stories.story_title),
           created_at = excluded.created_at,
           expires_at = excluded.expires_at
         RETURNING story_id`
      ).bind(
        session.username,
        storyId,
        story.title ?? null,
        now,
        now + WATCH.ttlSeconds,
        session.username,
        storyId,
        session.username,
        now,
        WATCH.maxPerUser
      ),
      c.env.DB.prepare(
        `DELETE FROM saved_stories
          WHERE username = ? AND story_id = ?
            AND EXISTS (SELECT 1 FROM watched_stories WHERE username = ? AND story_id = ?)`
      ).bind(session.username, storyId, session.username, storyId),
      c.env.DB.prepare(
        `DELETE FROM watch_pending
          WHERE username = ? AND story_id = ?
            AND EXISTS (SELECT 1 FROM watched_stories WHERE username = ? AND story_id = ?)`
      ).bind(session.username, storyId, session.username, storyId)
    ]);

    if (!results[0]?.results?.length) {
      return c.json({ error: "watch_limit" }, 409);
    }

    return c.json({ ok: true, watching: true, saved: false });
  }
);

account.post(
  "/watch/remove",
  rateLimit("account", RATE_LIMITS.account.limit, RATE_LIMITS.account.windowMs),
  async (c) => {
    const session = await withSession(c);
    if (session instanceof Response) {
      return session;
    }

    const body = await c.req.json<{ storyId?: unknown }>().catch(() => null);
    const storyId =
      typeof body?.storyId === "number" && Number.isSafeInteger(body.storyId) && body.storyId > 0
        ? body.storyId
        : null;
    if (!storyId) {
      return c.json({ error: "invalid_story" }, 400);
    }

    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM watched_stories WHERE username = ? AND story_id = ?").bind(
        session.username,
        storyId
      ),
      c.env.DB.prepare("DELETE FROM saved_stories WHERE username = ? AND story_id = ?").bind(
        session.username,
        storyId
      ),
      c.env.DB.prepare("DELETE FROM watch_pending WHERE username = ? AND story_id = ?").bind(
        session.username,
        storyId
      )
    ]);

    return c.json({ ok: true, watching: false, saved: false });
  }
);

account.get("/topics/follow", async (c) => {
  const topicId = c.req.query("topic") ?? "";
  if (!TOPICS.some((topic) => topic.id === topicId)) {
    return c.json({ error: "invalid_topic" }, 400);
  }

  if (c.env.TOPIC_CLASSIFY_ENABLED !== "1") {
    return c.json({ enabled: false, signedIn: false, verified: false, following: false });
  }

  const session = await getSession(c);
  if (!session) {
    return c.json({ enabled: true, signedIn: false, verified: false, following: false });
  }

  const following =
    session.verifiedAt === null
      ? false
      : Boolean(
          await c.env.DB.prepare(
            "SELECT 1 AS following FROM topic_subscriptions WHERE username = ? AND topic_id = ?"
          )
            .bind(session.username, topicId)
            .first()
        );

  return c.json({
    enabled: true,
    signedIn: true,
    verified: session.verifiedAt !== null,
    following
  });
});

account.post(
  "/topics/follow",
  rateLimit("account", RATE_LIMITS.account.limit, RATE_LIMITS.account.windowMs),
  async (c) => {
    if (c.env.TOPIC_CLASSIFY_ENABLED !== "1") {
      return c.json({ error: "not_found" }, 404);
    }

    const session = await withSession(c);
    if (session instanceof Response) {
      return session;
    }

    const body = await c.req.json<{ topic?: unknown; follow?: unknown }>().catch(() => null);
    const topicId =
      typeof body?.topic === "string" && TOPICS.some((topic) => topic.id === body.topic)
        ? body.topic
        : null;
    if (!topicId) {
      return c.json({ error: "invalid_topic" }, 400);
    }
    if (typeof body?.follow !== "boolean") {
      return c.json({ error: "invalid_request" }, 400);
    }

    if (!body.follow) {
      await c.env.DB.prepare("DELETE FROM topic_subscriptions WHERE username = ? AND topic_id = ?")
        .bind(session.username, topicId)
        .run();
      return c.json({ ok: true, following: false });
    }

    if (session.verifiedAt === null) {
      return c.json({ error: "verification_required" }, 403);
    }

    let maxSubscriptions: number;
    try {
      maxSubscriptions = loadTopicConfig(c.env).maxSubscriptionsPerUser;
    } catch {
      maxSubscriptions = TOPIC.maxSubscriptionsPerUser;
    }

    const existing = await c.env.DB.prepare(
      "SELECT 1 AS following FROM topic_subscriptions WHERE username = ? AND topic_id = ?"
    )
      .bind(session.username, topicId)
      .first<{ following: number }>();

    if (!existing) {
      const inserted = await c.env.DB.prepare(
        `INSERT OR IGNORE INTO topic_subscriptions (username, topic_id)
         SELECT ?, ?
          WHERE (SELECT COUNT(*) FROM topic_subscriptions WHERE username = ?) < ?
         RETURNING topic_id`
      )
        .bind(session.username, topicId, session.username, maxSubscriptions)
        .first<{ topic_id: string }>();

      if (!inserted) {
        const nowFollowing = await c.env.DB.prepare(
          "SELECT 1 AS following FROM topic_subscriptions WHERE username = ? AND topic_id = ?"
        )
          .bind(session.username, topicId)
          .first<{ following: number }>();
        if (!nowFollowing) {
          return c.json({ error: "subscription_limit" }, 409);
        }
      }
    }

    return c.json({ ok: true, following: true });
  }
);

account.get("/unread", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }

  c.header("Cache-Control", "no-store");
  return c.json({ unread: await getUnreadCount(c.env, session.username) });
});

account.post("/notifications/read", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }

  const body = await c.req.json<{ ids?: unknown; all?: unknown }>().catch(() => null);
  const now = Math.floor(Date.now() / 1000);

  if (body?.all === true) {
    await c.env.DB.prepare(
      "UPDATE notifications SET read_at = ? WHERE username = ? AND read_at IS NULL AND dismissed_at IS NULL AND deleted_at IS NULL"
    )
      .bind(now, session.username)
      .run();
    return c.json({ ok: true });
  }

  const ids = parseIds(body?.ids);
  if (ids.length === 0) {
    return c.json({ error: "missing_ids" }, 400);
  }

  await c.env.DB.prepare(
    `UPDATE notifications SET read_at = ?
      WHERE username = ? AND id IN (${ids.map(() => "?").join(",")})`
  )
    .bind(now, session.username, ...ids)
    .run();

  return c.json({ ok: true, ids });
});

account.post("/notifications/dismiss", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }

  const body = await c.req.json<{ ids?: unknown }>().catch(() => null);
  const ids = parseIds(body?.ids);
  if (ids.length === 0) {
    return c.json({ error: "missing_ids" }, 400);
  }

  await c.env.DB.prepare(
    `UPDATE notifications SET dismissed_at = ?
      WHERE username = ? AND id IN (${ids.map(() => "?").join(",")})`
  )
    .bind(Math.floor(Date.now() / 1000), session.username, ...ids)
    .run();

  return c.json({ ok: true, ids });
});

account.post("/notifications/restore", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }

  const body = await c.req.json<{ ids?: unknown }>().catch(() => null);
  const ids = parseIds(body?.ids);
  if (ids.length === 0) {
    return c.json({ error: "missing_ids" }, 400);
  }

  await c.env.DB.prepare(
    `UPDATE notifications SET dismissed_at = NULL
      WHERE username = ? AND id IN (${ids.map(() => "?").join(",")})`
  )
    .bind(session.username, ...ids)
    .run();

  return c.json({ ok: true, ids });
});

account.post(
  "/prefs",
  rateLimit("account", RATE_LIMITS.account.limit, RATE_LIMITS.account.windowMs),
  async (c) => {
    const session = await withSession(c);
    if (session instanceof Response) {
      return session;
    }

    const body = await c.req
      .json<{
        replies?: unknown;
        storyReplies?: unknown;
        pushSnippets?: unknown;
        mutes?: unknown;
      }>()
      .catch(() => null);

    const row = await c.env.DB.prepare("SELECT prefs_json FROM claims WHERE username = ?")
      .bind(session.username)
      .first<{ prefs_json: string }>();
    const current = parsePreferences(row?.prefs_json);
    const next = parsePreferences(
      JSON.stringify({
        ...current,
        replies: typeof body?.replies === "boolean" ? body.replies : current.replies,
        storyReplies:
          typeof body?.storyReplies === "boolean" ? body.storyReplies : current.storyReplies,
        pushSnippets:
          typeof body?.pushSnippets === "boolean" ? body.pushSnippets : current.pushSnippets,
        mutes: Array.isArray(body?.mutes) ? body.mutes : current.mutes
      })
    );

    await c.env.DB.prepare("UPDATE claims SET prefs_json = ? WHERE username = ?")
      .bind(serializePreferences(next), session.username)
      .run();

    return c.json({ ok: true, prefs: next });
  }
);

account.post(
  "/mute",
  rateLimit("account", RATE_LIMITS.account.limit, RATE_LIMITS.account.windowMs),
  async (c) => {
    const session = await withSession(c);
    if (session instanceof Response) {
      return session;
    }

    const body = await c.req.json<{ author?: unknown; muted?: unknown }>().catch(() => null);
    const author = normalizeMuteAuthor(body?.author);
    const muted = body?.muted !== false;

    if (!author) {
      return c.json({ error: "invalid_author" }, 400);
    }

    const row = await c.env.DB.prepare("SELECT prefs_json FROM claims WHERE username = ?")
      .bind(session.username)
      .first<{ prefs_json: string }>();
    const prefs = parsePreferences(row?.prefs_json);
    const mutes = new Set(prefs.mutes);
    if (muted) {
      mutes.add(author);
    } else {
      mutes.delete(author);
    }

    prefs.mutes = [...mutes].slice(-500);
    await c.env.DB.prepare("UPDATE claims SET prefs_json = ? WHERE username = ?")
      .bind(serializePreferences(prefs), session.username)
      .run();

    return c.json({ ok: true, mutes: prefs.mutes });
  }
);

account.post("/devices/revoke-push", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }

  const body = await c.req.json<{ deviceId?: unknown }>().catch(() => null);
  if (typeof body?.deviceId !== "string" || body.deviceId.length === 0) {
    return c.json({ error: "invalid_device" }, 400);
  }

  await c.env.DB.batch([
    c.env.DB.prepare(
      "DELETE FROM push_clicks WHERE subscription_id IN (SELECT id FROM push_subs WHERE username = ? AND device_id = ?)"
    ).bind(session.username, body.deviceId),
    c.env.DB.prepare("DELETE FROM push_subs WHERE username = ? AND device_id = ?").bind(
      session.username,
      body.deviceId
    )
  ]);
  return c.json({ ok: true });
});

account.post("/devices/revoke-all", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }

  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM claim_tokens WHERE username = ?").bind(session.username),
    c.env.DB.prepare("DELETE FROM pair_codes WHERE username = ?").bind(session.username),
    c.env.DB.prepare(
      "DELETE FROM push_clicks WHERE subscription_id IN (SELECT id FROM push_subs WHERE username = ?)"
    ).bind(session.username),
    c.env.DB.prepare("DELETE FROM push_subs WHERE username = ?").bind(session.username)
  ]);
  clearSessionCookies(c);
  return c.json({ ok: true });
});

account.get("/devices", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }

  const rows = await c.env.DB.prepare(
    "SELECT device_id, label, created_at, last_seen_at FROM claim_tokens WHERE username = ? ORDER BY created_at DESC"
  )
    .bind(session.username)
    .all<{
      device_id: string;
      label: string | null;
      created_at: number;
      last_seen_at: number | null;
    }>();

  return c.json({
    devices: (rows.results ?? []).map((row) => ({
      deviceId: row.device_id,
      label: row.label,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      current: row.device_id === session.deviceId
    }))
  });
});

account.post("/devices/revoke", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }

  const body = await c.req.json<{ deviceId?: unknown }>().catch(() => null);
  const deviceId = typeof body?.deviceId === "string" ? body.deviceId : "";
  if (!deviceId) {
    return c.json({ error: "missing_device" }, 400);
  }

  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM claim_tokens WHERE username = ? AND device_id = ?").bind(
      session.username,
      deviceId
    ),
    c.env.DB.prepare(
      "DELETE FROM push_clicks WHERE subscription_id IN (SELECT id FROM push_subs WHERE username = ? AND device_id = ?)"
    ).bind(session.username, deviceId),
    c.env.DB.prepare("DELETE FROM push_subs WHERE username = ? AND device_id = ?").bind(
      session.username,
      deviceId
    )
  ]);

  if (deviceId === session.deviceId) {
    clearSessionCookies(c);
  }

  return c.json({ ok: true });
});

account.get("/account/export", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }

  const notifications: unknown[] = [];
  let cursor = 0;

  for (;;) {
    const page = await c.env.DB.prepare(
      `SELECT id, comment_id, story_id, parent_id, author, story_title, snippet,
              parent_excerpt, created_at, read_at, dismissed_at, kind
         FROM notifications
        WHERE username = ? AND id > ?
        ORDER BY id ASC
        LIMIT 500`
    )
      .bind(session.username, cursor)
      .all<{ id: number }>();

    const rows = page.results ?? [];
    notifications.push(...rows);

    if (rows.length < 500) {
      break;
    }
    cursor = rows[rows.length - 1]?.id ?? cursor;
  }

  const rateKeys = [`pair:user:${session.username}`, `recover:user:${session.username}`];
  const [
    claim,
    devices,
    claimedComments,
    claimedStories,
    capSeen,
    capCounters,
    dlq,
    rateEvents,
    commentAuthors,
    pushSubs,
    pushDlq,
    pushClicks,
    watchedStories,
    savedStories,
    topicSubscriptions,
    topicPending,
    topicNotified,
    topicDigests,
    topicDigestItems,
    topicFlushDue,
    topicDlq
  ] = await Promise.all([
    c.env.DB.prepare(
      "SELECT username, created_at, notify_since, last_seen_at, verified_at, prefs_json FROM claims WHERE username = ?"
    )
      .bind(session.username)
      .first(),
    c.env.DB.prepare(
      "SELECT device_id, label, created_at, last_seen_at FROM claim_tokens WHERE username = ?"
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare("SELECT comment_id, created_at_i FROM claimed_comments WHERE username = ?")
      .bind(session.username)
      .all(),
    c.env.DB.prepare("SELECT story_id, created_at_i FROM claimed_stories WHERE username = ?")
      .bind(session.username)
      .all(),
    c.env.DB.prepare("SELECT comment_id, day FROM cap_seen WHERE username = ?")
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      "SELECT kind, scope_id, day, n, suppressed FROM cap_counters WHERE username = ?"
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare("SELECT comment_id, payload, created_at FROM notify_dlq WHERE username = ?")
      .bind(session.username)
      .all(),
    c.env.DB.prepare("SELECT key, day, n FROM rate_events WHERE key IN (?, ?)")
      .bind(...rateKeys)
      .all(),
    c.env.DB.prepare(
      `SELECT comment_id, author, checked_at
           FROM comment_authors
          WHERE author = ?
             OR comment_id IN (SELECT comment_id FROM claimed_comments WHERE username = ?)`
    )
      .bind(session.username, session.username)
      .all(),
    c.env.DB.prepare(
      `SELECT id, device_id, endpoint, ua, created_at, last_used_at, disabled_at, vapid_version
         FROM push_subs
        WHERE username = ?`
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      "SELECT subscription_id, notification_id, comment_id, payload, reason, created_at FROM push_dlq WHERE username = ?"
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      `SELECT sig_hash, subscription_id, used_at, kind
         FROM push_clicks
        WHERE subscription_id IN (SELECT id FROM push_subs WHERE username = ?)`
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      "SELECT story_id, story_title, created_at, expires_at FROM watched_stories WHERE username = ?"
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      "SELECT story_id, story_title, created_at FROM saved_stories WHERE username = ?"
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      `SELECT topic_id, created_at FROM topic_subscriptions WHERE username = ? LIMIT ${TOPIC_EXPORT_LIMIT + 1}`
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      `SELECT story_id, topic_id, score, story_title, story_url, story_author, enqueued_at,
              deferred_until
         FROM topic_pending WHERE username = ? LIMIT ${TOPIC_EXPORT_LIMIT + 1}`
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      `SELECT story_id, notified_at FROM topic_notified WHERE username = ?
        LIMIT ${TOPIC_EXPORT_LIMIT + 1}`
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      `SELECT id, window_start, story_count, created_at, push_state, push_handled_at,
              push_attempts, next_push_attempt_at, read_at, dismissed_at, deleted_at
         FROM topic_digests WHERE username = ? ORDER BY created_at DESC LIMIT ${TOPIC_EXPORT_LIMIT + 1}`
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      `SELECT digest_id, story_id, topic_id, topic_label, score, story_title, story_url,
              story_author, rank
         FROM topic_digest_items WHERE username = ? LIMIT ${TOPIC_EXPORT_LIMIT + 1}`
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      `SELECT username, due_at FROM topic_flush_due WHERE username = ?
        LIMIT ${TOPIC_EXPORT_LIMIT + 1}`
    )
      .bind(session.username)
      .all(),
    c.env.DB.prepare(
      // Topic DLQ is operational. Fan-out rows carry the affected username cursor;
      // classification rows use NULL and are pruned by topic retention instead.
      `SELECT story_id, topic_id, payload, attempts, created_at FROM topic_dlq
        WHERE username = ? ORDER BY created_at DESC LIMIT ${TOPIC_EXPORT_LIMIT + 1}`
    )
      .bind(session.username)
      .all()
  ]);

  const bounded = (rows: unknown[] | undefined) => {
    const values = rows ?? [];
    return {
      rows: values.slice(0, TOPIC_EXPORT_LIMIT),
      truncated: values.length > TOPIC_EXPORT_LIMIT
    };
  };
  const topicSubscriptionsExport = bounded(topicSubscriptions.results);
  const topicPendingExport = bounded(topicPending.results);
  const topicNotifiedExport = bounded(topicNotified.results);
  const topicDigestsExport = bounded(topicDigests.results);
  const topicDigestItemsExport = bounded(topicDigestItems.results);
  const topicFlushDueExport = bounded(topicFlushDue.results);
  const topicDlqExport = bounded(topicDlq.results);

  c.header("Content-Disposition", `attachment; filename="hackandchat-${session.username}.json"`);

  return c.json({
    exportedAt: new Date().toISOString(),
    claim: claim ?? null,
    devices: devices.results ?? [],
    notifications,
    claimedComments: claimedComments.results ?? [],
    claimedStories: claimedStories.results ?? [],
    capSeen: capSeen.results ?? [],
    capCounters: capCounters.results ?? [],
    dlq: dlq.results ?? [],
    rateEvents: rateEvents.results ?? [],
    commentAuthors: commentAuthors.results ?? [],
    pushSubs: pushSubs.results ?? [],
    pushDlq: pushDlq.results ?? [],
    pushClicks: pushClicks.results ?? [],
    watchedStories: watchedStories.results ?? [],
    savedStories: savedStories.results ?? [],
    topicSubscriptions: topicSubscriptionsExport.rows,
    topicPending: topicPendingExport.rows,
    topicNotified: topicNotifiedExport.rows,
    topicDigests: topicDigestsExport.rows,
    topicDigestItems: topicDigestItemsExport.rows,
    topicFlushDue: topicFlushDueExport.rows,
    topicDlq: topicDlqExport.rows,
    truncated: {
      topicSubscriptions: topicSubscriptionsExport.truncated,
      topicPending: topicPendingExport.truncated,
      topicNotified: topicNotifiedExport.truncated,
      topicDigests: topicDigestsExport.truncated,
      topicDigestItems: topicDigestItemsExport.truncated,
      topicFlushDue: topicFlushDueExport.truncated,
      topicDlq: topicDlqExport.truncated
    },
    topicExportLimit: TOPIC_EXPORT_LIMIT
  });
});

account.post("/account/purge", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }

  const tables = [
    "notifications",
    "notify_dlq",
    "push_dlq",
    "cap_seen",
    "cap_counters",
    "claim_proofs",
    "claim_recoveries",
    "pair_codes",
    "push_subs",
    "claimed_comments",
    "claimed_stories",
    "claim_tokens",
    "security_alerts",
    "watched_stories",
    "saved_stories",
    "watch_pending",
    "watch_seen",
    "topic_digest_items",
    "topic_digests",
    "topic_notified",
    "topic_pending",
    "topic_subscriptions",
    "topic_flush_leases",
    "topic_flush_due",
    "topic_dlq",
    "claims"
  ];

  const rateKeys = [`pair:user:${session.username}`, `recover:user:${session.username}`];
  await c.env.DB.batch([
    c.env.DB.prepare(
      "DELETE FROM push_clicks WHERE subscription_id IN (SELECT id FROM push_subs WHERE username = ?)"
    ).bind(session.username),
    c.env.DB.prepare(
      `DELETE FROM comment_authors
        WHERE author = ?
           OR comment_id IN (SELECT comment_id FROM claimed_comments WHERE username = ?)`
    ).bind(session.username, session.username),
    ...tables.map((table) =>
      c.env.DB.prepare(`DELETE FROM ${table} WHERE username = ?`).bind(session.username)
    ),
    c.env.DB.prepare("DELETE FROM rate_events WHERE key IN (?, ?)").bind(...rateKeys),
    c.env.DB.prepare(
      "INSERT INTO purged_claims (username, purged_at) VALUES (?, ?) ON CONFLICT(username) DO UPDATE SET purged_at = excluded.purged_at"
    ).bind(session.username, Math.floor(Date.now() / 1000))
  ]);
  clearSessionCookies(c);

  return c.json({ ok: true });
});
account.post(
  "/push/subscribe",
  rateLimit("account", RATE_LIMITS.account.limit, RATE_LIMITS.account.windowMs),
  async (c) => {
    const session = await withSession(c);
    if (session instanceof Response) {
      return session;
    }
    if (session.verifiedAt === null) {
      return c.json({ error: "verification_required" }, 403);
    }
    if (!(await pushReady(c.env))) {
      return c.json({ error: "push_unavailable" }, 503);
    }

    const body = await c.req
      .json<{ endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }>()
      .catch(() => null);
    const endpoint = validatePushEndpoint(body?.endpoint);
    if (!endpoint) {
      return c.json({ error: "invalid_subscription" }, 400);
    }
    if (!validatePushKeys(body?.keys?.p256dh, body?.keys?.auth)) {
      return c.json({ error: "invalid_subscription" }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const ua = (c.req.header("user-agent") ?? "").slice(0, 200) || null;
    const fingerprint = await vapidFingerprint(c.env);
    const existing = await c.env.DB.prepare(
      "SELECT id, disabled_at FROM push_subs WHERE username = ? AND endpoint = ?"
    )
      .bind(session.username, endpoint)
      .first<{ id: number; disabled_at: number | null }>();

    const values = [
      session.username,
      session.deviceId,
      endpoint,
      body?.keys?.p256dh,
      body?.keys?.auth,
      PUSH_VAPID_VERSION,
      fingerprint,
      ua,
      now
    ];
    const insert =
      existing?.disabled_at === null
        ? c.env.DB.prepare(
            `INSERT INTO push_subs
             (username, device_id, endpoint, p256dh, auth, vapid_version, vapid_fingerprint, ua, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(username, endpoint) DO UPDATE SET
             device_id = excluded.device_id,
             p256dh = excluded.p256dh,
             auth = excluded.auth,
             ua = excluded.ua,
             vapid_version = excluded.vapid_version,
             vapid_fingerprint = excluded.vapid_fingerprint,
             created_at = excluded.created_at,
             last_used_at = NULL,
             disabled_at = NULL
           RETURNING id`
          ).bind(...values)
        : c.env.DB.prepare(
            `INSERT INTO push_subs
             (username, device_id, endpoint, p256dh, auth, vapid_version, vapid_fingerprint, ua, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE (SELECT COUNT(*) FROM push_subs
                    WHERE username = ? AND disabled_at IS NULL) < ?
           ON CONFLICT(username, endpoint) DO UPDATE SET
             device_id = excluded.device_id,
             p256dh = excluded.p256dh,
             auth = excluded.auth,
             ua = excluded.ua,
             vapid_version = excluded.vapid_version,
             vapid_fingerprint = excluded.vapid_fingerprint,
             created_at = excluded.created_at,
             last_used_at = NULL,
             disabled_at = NULL
           RETURNING id`
          ).bind(...values, session.username, PUSH_MAX_SUBSCRIPTIONS_PER_USER);
    const inserted = await insert.run<{ id: number }>();
    if (!inserted.results?.length) {
      return c.json({ error: "subscription_limit" }, 409);
    }

    await c.env.DB.batch([
      c.env.DB.prepare(
        "DELETE FROM push_clicks WHERE subscription_id IN (SELECT id FROM push_subs WHERE endpoint = ? AND username <> ?)"
      ).bind(endpoint, session.username),
      c.env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ? AND username <> ?").bind(
        endpoint,
        session.username
      )
    ]);

    return c.json({ ok: true });
  }
);

account.post(
  "/push/refresh",
  rateLimit("account", RATE_LIMITS.account.limit, RATE_LIMITS.account.windowMs),
  async (c) => {
    if (c.req.header("x-push-refresh") !== "1") {
      return c.json({ error: "invalid_refresh" }, 403);
    }
    const session = await withSession(c);
    if (session instanceof Response) {
      return session;
    }
    if (session.verifiedAt === null) {
      return c.json({ error: "verification_required" }, 403);
    }
    if (!(await pushReady(c.env))) {
      return c.json({ error: "push_unavailable" }, 503);
    }

    const body = await c.req
      .json<{ endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }>()
      .catch(() => null);
    const endpoint = validatePushEndpoint(body?.endpoint);
    if (!endpoint || !validatePushKeys(body?.keys?.p256dh, body?.keys?.auth)) {
      return c.json({ error: "invalid_subscription" }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const ua = (c.req.header("user-agent") ?? "").slice(0, 200) || null;
    const fingerprint = await vapidFingerprint(c.env);
    const existing = await c.env.DB.prepare(
      "SELECT id, disabled_at FROM push_subs WHERE username = ? AND endpoint = ?"
    )
      .bind(session.username, endpoint)
      .first<{ id: number; disabled_at: number | null }>();
    const values = [
      session.username,
      session.deviceId,
      endpoint,
      body?.keys?.p256dh,
      body?.keys?.auth,
      PUSH_VAPID_VERSION,
      fingerprint,
      ua,
      now
    ];
    const insert =
      existing?.disabled_at === null
        ? c.env.DB.prepare(
            `INSERT INTO push_subs
             (username, device_id, endpoint, p256dh, auth, vapid_version, vapid_fingerprint, ua, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(username, endpoint) DO UPDATE SET
             device_id = excluded.device_id,
             p256dh = excluded.p256dh,
             auth = excluded.auth,
             ua = excluded.ua,
             vapid_version = excluded.vapid_version,
             vapid_fingerprint = excluded.vapid_fingerprint,
             created_at = excluded.created_at,
             last_used_at = NULL,
             disabled_at = NULL
           RETURNING id`
          ).bind(...values)
        : c.env.DB.prepare(
            `INSERT INTO push_subs
             (username, device_id, endpoint, p256dh, auth, vapid_version, vapid_fingerprint, ua, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE (SELECT COUNT(*) FROM push_subs
                    WHERE username = ? AND disabled_at IS NULL) < ?
           ON CONFLICT(username, endpoint) DO UPDATE SET
             device_id = excluded.device_id,
             p256dh = excluded.p256dh,
             auth = excluded.auth,
             ua = excluded.ua,
             vapid_version = excluded.vapid_version,
             vapid_fingerprint = excluded.vapid_fingerprint,
             created_at = excluded.created_at,
             last_used_at = NULL,
             disabled_at = NULL
           RETURNING id`
          ).bind(...values, session.username, PUSH_MAX_SUBSCRIPTIONS_PER_USER);
    const inserted = await insert.run<{ id: number }>();
    if (!inserted.results?.length) {
      return c.json({ error: "subscription_limit" }, 409);
    }
    await c.env.DB.batch([
      c.env.DB.prepare(
        "DELETE FROM push_clicks WHERE subscription_id IN (SELECT id FROM push_subs WHERE endpoint = ? AND username <> ?)"
      ).bind(endpoint, session.username),
      c.env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ? AND username <> ?").bind(
        endpoint,
        session.username
      )
    ]);
    return c.json({ ok: true });
  }
);

account.post(
  "/push/test",
  rateLimit("account", RATE_LIMITS.account.limit, RATE_LIMITS.account.windowMs),
  async (c) => {
    const session = await withSession(c);
    if (session instanceof Response) {
      return session;
    }
    if (session.verifiedAt === null) {
      return c.json({ error: "verification_required" }, 403);
    }
    if (!(await pushReady(c.env))) {
      return c.json({ error: "push_unavailable" }, 503);
    }

    const sent = await enqueueTestPush(c.env, session.username, session.deviceId);
    if (sent === 0) {
      return c.json({ error: "no_subscription" }, 409);
    }
    return c.json({ ok: true, sent });
  }
);

account.post(
  "/push/unsubscribe",
  rateLimit("account", RATE_LIMITS.account.limit, RATE_LIMITS.account.windowMs),
  async (c) => {
    const session = await withSession(c);
    if (session instanceof Response) {
      return session;
    }

    const body = await c.req.json<{ endpoint?: unknown }>().catch(() => null);
    const endpoint = validatePushEndpoint(body?.endpoint);
    if (!endpoint) {
      return c.json({ error: "invalid_subscription" }, 400);
    }

    await c.env.DB.batch([
      c.env.DB.prepare(
        "DELETE FROM push_clicks WHERE subscription_id IN (SELECT id FROM push_subs WHERE username = ? AND endpoint = ?)"
      ).bind(session.username, endpoint),
      c.env.DB.prepare("DELETE FROM push_subs WHERE username = ? AND endpoint = ?").bind(
        session.username,
        endpoint
      )
    ]);
    return c.json({ ok: true });
  }
);
