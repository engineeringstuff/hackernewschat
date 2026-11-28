import { Hono } from "hono";
import type { Context } from "hono";
import { RATE_LIMITS } from "../../shared/config";
import type { AppEnv } from "../../shared/env";
import { normaliseMuteAuthor, parsePreferences, serialisePreferences } from "../../shared/prefs";
import { getSession, clearSessionCookies } from "../identity";
import { getUnreadCount } from "../inbox";
import { rateLimit } from "../rate-limit";
import { csrfGuard, csrfTokenGuard, privateNoStore } from "../middleware";

export const account = new Hono<AppEnv>();

account.use("*", privateNoStore, csrfGuard, csrfTokenGuard);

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
): Promise<{ username: string; deviceId: string } | Response> {
  const session = await getSession(c);
  if (!session) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return { username: session.username, deviceId: session.deviceId };
}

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
      .bind(serialisePreferences(next), session.username)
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
    const author = normaliseMuteAuthor(body?.author);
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

    prefs.mutes = [...mutes].slice(0, 500);
    await c.env.DB.prepare("UPDATE claims SET prefs_json = ? WHERE username = ?")
      .bind(serialisePreferences(prefs), session.username)
      .run();

    return c.json({ ok: true, mutes: prefs.mutes });
  }
);

account.post("/devices/revoke-all", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }

  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM claim_tokens WHERE username = ?").bind(session.username),
    c.env.DB.prepare("DELETE FROM pair_codes WHERE username = ?").bind(session.username),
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
              parent_excerpt, created_at, read_at, dismissed_at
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
    commentAuthors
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
      .all()
  ]);

  c.header("Content-Disposition", `attachment; filename="hackernewschat-${session.username}.json"`);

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
    commentAuthors: commentAuthors.results ?? []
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
    "cap_seen",
    "cap_counters",
    "claim_proofs",
    "claim_recoveries",
    "pair_codes",
    "push_subs",
    "claimed_comments",
    "claimed_stories",
    "claim_tokens",
    "claims"
  ];

  const rateKeys = [`pair:user:${session.username}`, `recover:user:${session.username}`];
  await c.env.DB.batch([
    c.env.DB.prepare(
      `DELETE FROM comment_authors
        WHERE author = ?
           OR comment_id IN (SELECT comment_id FROM claimed_comments WHERE username = ?)`
    ).bind(session.username, session.username),
    ...tables.map((table) =>
      c.env.DB.prepare(`DELETE FROM ${table} WHERE username = ?`).bind(session.username)
    ),
    c.env.DB.prepare("DELETE FROM rate_events WHERE key IN (?, ?)").bind(...rateKeys)
  ]);
  clearSessionCookies(c);

  return c.json({ ok: true });
});
account.post("/push/subscribe", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }
  return c.json({ error: "not_implemented" }, 501);
});

account.post("/push/unsubscribe", async (c) => {
  const session = await withSession(c);
  if (session instanceof Response) {
    return session;
  }
  return c.json({ error: "not_implemented" }, 501);
});
