import type { Env } from "../shared/env";
import { alert } from "../shared/alert";
import { errorMessage, log } from "../shared/log";

const DAY = 86_400;

const USER_TABLES = [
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

async function releaseClaims(env: Env, usernames: string[]): Promise<void> {
  for (let index = 0; index < usernames.length; index += 50) {
    const batch = usernames.slice(index, index + 50);
    const placeholders = batch.map(() => "?").join(", ");
    const statements = USER_TABLES.map((table) =>
      env.DB.prepare(`DELETE FROM ${table} WHERE username IN (${placeholders})`).bind(...batch)
    );
    await env.DB.batch(statements);
  }
}

export async function prune(env: Env, now = Math.floor(Date.now() / 1000)): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM notifications WHERE dismissed_at IS NOT NULL AND dismissed_at < ?"
    ).bind(now - 7 * DAY),
    env.DB.prepare("DELETE FROM notifications WHERE dismissed_at IS NULL AND created_at < ?").bind(
      now - 30 * DAY
    ),
    env.DB.prepare("DELETE FROM cap_seen WHERE day < ?").bind(
      new Date((now - 7 * DAY) * 1000).toISOString().slice(0, 10)
    ),
    env.DB.prepare("DELETE FROM cap_counters WHERE day < ?").bind(
      new Date((now - 30 * DAY) * 1000).toISOString().slice(0, 10)
    ),
    env.DB.prepare(
      "DELETE FROM cap_counters WHERE kind IN ('push_hour', 'push_test_hour', 'push_watch_hour', 'push_topic_hour') AND day < ?"
    ).bind(new Date((now - 2 * DAY) * 1000).toISOString().slice(0, 10)),
    env.DB.prepare(
      "UPDATE push_subs SET disabled_at = ? WHERE disabled_at IS NULL AND COALESCE(last_used_at, created_at) < ?"
    ).bind(now, now - 90 * DAY),
    env.DB.prepare("DELETE FROM push_subs WHERE COALESCE(last_used_at, created_at) < ?").bind(
      now - 365 * DAY
    ),
    env.DB.prepare("DELETE FROM comment_authors WHERE checked_at < ?").bind(now - 30 * DAY),
    env.DB.prepare("DELETE FROM claimed_comments WHERE created_at_i < ?").bind(now - 90 * DAY),
    env.DB.prepare("DELETE FROM claimed_stories WHERE created_at_i < ?").bind(now - 90 * DAY),
    env.DB.prepare("DELETE FROM watched_stories WHERE expires_at < ?").bind(now),
    env.DB.prepare(
      `DELETE FROM watch_pending
        WHERE NOT EXISTS (
          SELECT 1 FROM watched_stories ws
           WHERE ws.username = watch_pending.username AND ws.story_id = watch_pending.story_id
        )`
    ),
    env.DB.prepare("DELETE FROM watch_seen WHERE created_at < ?").bind(now - 8 * DAY),
    env.DB.prepare("DELETE FROM notify_dlq WHERE created_at < ?").bind(now - 30 * DAY),
    env.DB.prepare("DELETE FROM push_dlq WHERE created_at < ?").bind(now - 30 * DAY),
    env.DB.prepare("DELETE FROM push_clicks WHERE used_at < ?").bind(now - 2 * DAY),
    env.DB.prepare(
      "DELETE FROM push_clicks WHERE subscription_id NOT IN (SELECT id FROM push_subs)"
    ),
    env.DB.prepare("DELETE FROM claim_proofs WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM pair_codes WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM claim_recoveries WHERE execute_after < ?").bind(now - DAY),
    env.DB.prepare("DELETE FROM rate_events WHERE day < ?").bind(
      new Date((now - 2 * DAY) * 1000).toISOString().slice(0, 10)
    ),
    env.DB.prepare("DELETE FROM live_metrics WHERE day < ?").bind(
      new Date((now - 90 * DAY) * 1000).toISOString().slice(0, 10)
    ),
    env.DB.prepare(
      `DELETE FROM claim_tokens
        WHERE token_hash IN (
          SELECT t.token_hash
            FROM claim_tokens t
            JOIN claims c ON c.username = t.username
           WHERE (c.verified_at IS NOT NULL
                  AND COALESCE(t.last_seen_at, t.created_at) < ?)
              OR (c.verified_at IS NULL
                  AND COALESCE(t.last_seen_at, t.created_at) < ?)
        )`
    ).bind(now - 180 * DAY, now - 30 * DAY),
    env.DB.prepare(
      "DELETE FROM claim_tokens WHERE NOT EXISTS (SELECT 1 FROM claims c WHERE c.username = claim_tokens.username)"
    )
  ]);

  const unused = await env.DB.prepare(
    `SELECT c.username
       FROM claims c
      WHERE NOT EXISTS (SELECT 1 FROM claim_tokens t WHERE t.username = c.username)
        AND c.verified_at IS NULL
        AND COALESCE(c.last_seen_at, c.created_at) < ?`
  )
    .bind(now - 7 * DAY)
    .all<{ username: string }>();

  const idleUnverified = await env.DB.prepare(
    `SELECT username
       FROM claims
      WHERE verified_at IS NULL
        AND COALESCE(last_seen_at, created_at) < ?`
  )
    .bind(now - 30 * DAY)
    .all<{ username: string }>();

  const usernames = [
    ...new Set([
      ...(unused.results ?? []).map((row) => row.username),
      ...(idleUnverified.results ?? []).map((row) => row.username)
    ])
  ];

  if (usernames.length > 0) {
    await releaseClaims(env, usernames);
  }

  await env.DB.prepare(
    "INSERT INTO cursor (name, value) VALUES ('last_prune_at', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
  )
    .bind(now)
    .run();
}

export async function pruneJob(env: Env): Promise<void> {
  try {
    const now = Math.floor(Date.now() / 1000);
    const row = await env.DB.prepare(
      "SELECT value FROM cursor WHERE name = 'last_prune_at'"
    ).first<{ value: number }>();

    if (row && now - row.value < 3_600) {
      return;
    }

    await prune(env, now);
    log("info", "prune_complete", { at: now });
  } catch (error) {
    await alert(env, "prune_failed", { error: errorMessage(error) });
  }
}
