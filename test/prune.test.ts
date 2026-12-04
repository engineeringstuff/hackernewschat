import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { prune } from "../src/worker/prune";

const DAY = 86_400;

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM notifications"),
    env.DB.prepare("DELETE FROM notify_dlq"),
    env.DB.prepare("DELETE FROM cap_seen"),
    env.DB.prepare("DELETE FROM cap_counters"),
    env.DB.prepare("DELETE FROM comment_authors"),
    env.DB.prepare("DELETE FROM claimed_comments"),
    env.DB.prepare("DELETE FROM claimed_stories"),
    env.DB.prepare("DELETE FROM watched_stories"),
    env.DB.prepare("DELETE FROM saved_stories"),
    env.DB.prepare("DELETE FROM watch_pending"),
    env.DB.prepare("DELETE FROM watch_seen"),
    env.DB.prepare("DELETE FROM claim_proofs"),
    env.DB.prepare("DELETE FROM claim_recoveries"),
    env.DB.prepare("DELETE FROM pair_codes"),
    env.DB.prepare("DELETE FROM claim_tokens"),
    env.DB.prepare("DELETE FROM claims"),
    env.DB.prepare("DELETE FROM topic_digest_items"),
    env.DB.prepare("DELETE FROM topic_digests"),
    env.DB.prepare("DELETE FROM topic_notified"),
    env.DB.prepare("DELETE FROM topic_pending"),
    env.DB.prepare("DELETE FROM topic_subscriptions"),
    env.DB.prepare("DELETE FROM topic_flush_due"),
    env.DB.prepare("DELETE FROM topic_flush_leases"),
    env.DB.prepare("DELETE FROM topic_dlq"),
    env.DB.prepare("DELETE FROM rate_events"),
    env.DB.prepare("DELETE FROM cursor")
  ]);
});

describe("prune", () => {
  it("removes expired watches and stale watch dedupe state", async () => {
    const now = 2_000_000_000;

    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, verified_at) VALUES ('u', ?, ?, ?)"
      ).bind(now - 10 * DAY, now - 10 * DAY, now - 10 * DAY),
      env.DB.prepare(
        "INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at) VALUES ('u', 1, 'Story', ?, ?)"
      ).bind(now - 10 * DAY, now - 1),
      env.DB.prepare(
        "INSERT INTO saved_stories (username, story_id, story_title, created_at) VALUES ('u', 3, 'Saved', ?)"
      ).bind(now - 10 * DAY),
      env.DB.prepare(
        `INSERT INTO watch_pending
           (username, story_id, story_title, comment_count, latest_comment_id, latest_parent_id,
            latest_author, latest_snippet, first_at, last_at, due_at)
         VALUES ('u', 2, 'Story', 1, 10, 1, 'author', 'snippet', ?, ?, ?)`
      ).bind(now - DAY, now - DAY, now - 60),
      env.DB.prepare(
        "INSERT INTO watch_seen (username, comment_id, created_at) VALUES ('u', 20, ?)"
      ).bind(now - 9 * DAY),
      env.DB.prepare(
        "INSERT INTO watch_seen (username, comment_id, created_at) VALUES ('u', 21, ?)"
      ).bind(now)
    ]);

    await prune(env, now);

    const watch = await env.DB.prepare(
      "SELECT story_id FROM watched_stories WHERE username = 'u'"
    ).first();
    const saved = await env.DB.prepare(
      "SELECT story_id FROM saved_stories WHERE username = 'u'"
    ).first<{ story_id: number }>();
    const pending = await env.DB.prepare(
      "SELECT story_id FROM watch_pending WHERE username = 'u'"
    ).first();
    const seen = await env.DB.prepare(
      "SELECT comment_id FROM watch_seen WHERE username = 'u' ORDER BY comment_id"
    ).all<{ comment_id: number }>();

    expect(watch).toBeNull();
    expect(saved?.story_id).toBe(3);
    expect(pending).toBeNull();
    expect(seen.results).toEqual([{ comment_id: 21 }]);
  });

  it("removes old personal state and releases idle unverified claims", async () => {
    const now = 2_000_000_000;

    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, last_seen_at) VALUES ('old', ?, ?, ?)"
      ).bind(now - 40 * DAY, now - 40 * DAY, now - 40 * DAY),
      env.DB.prepare(
        "INSERT INTO claim_tokens (token_hash, username, device_id, created_at, last_seen_at) VALUES ('old-token', 'old', 'device', ?, ?)"
      ).bind(now - 40 * DAY, now - 40 * DAY),
      env.DB.prepare(
        "INSERT INTO notifications (username, comment_id, author, created_at, dismissed_at) VALUES ('old', 1, 'bob', ?, ?)"
      ).bind(now - 10 * DAY, now - 10 * DAY),
      env.DB.prepare(
        "INSERT INTO comment_authors (comment_id, author, checked_at) VALUES (99, 'old', ?)"
      ).bind(now - 40 * DAY),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (100, 'old', ?)"
      ).bind(now - 100 * DAY),
      env.DB.prepare(
        "INSERT INTO saved_stories (username, story_id, story_title, created_at) VALUES ('old', 1, 'Saved', ?)"
      ).bind(now - 40 * DAY),
      env.DB.prepare(
        "INSERT INTO saved_stories (username, story_id, story_title, created_at) VALUES ('active', 2, 'Saved', ?)"
      ).bind(now),
      env.DB.prepare(
        "INSERT INTO saved_stories (username, story_id, story_title, created_at) VALUES ('verified', 3, 'Saved', ?)"
      ).bind(now - 40 * DAY),
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, last_seen_at) VALUES ('active', ?, ?, ?)"
      ).bind(now, now, now),
      env.DB.prepare(
        "INSERT INTO claim_tokens (token_hash, username, device_id, created_at, last_seen_at) VALUES ('active-token', 'active', 'device', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, last_seen_at, verified_at) VALUES ('verified', ?, ?, ?, ?)"
      ).bind(now - 40 * DAY, now - 40 * DAY, now - 40 * DAY, now - 50 * DAY)
    ]);

    await prune(env, now);

    const oldClaim = await env.DB.prepare(
      "SELECT username FROM claims WHERE username = 'old'"
    ).first();
    const activeClaim = await env.DB.prepare(
      "SELECT username FROM claims WHERE username = 'active'"
    ).first();
    const oldNotification = await env.DB.prepare(
      "SELECT id FROM notifications WHERE username = 'old'"
    ).first();
    const oldAuthor = await env.DB.prepare(
      "SELECT comment_id FROM comment_authors WHERE comment_id = 99"
    ).first();
    const oldClaimed = await env.DB.prepare(
      "SELECT comment_id FROM claimed_comments WHERE comment_id = 100"
    ).first();
    const verifiedClaim = await env.DB.prepare(
      "SELECT username FROM claims WHERE username = 'verified'"
    ).first();
    const oldSaved = await env.DB.prepare(
      "SELECT story_id FROM saved_stories WHERE username = 'old'"
    ).first();
    const activeSaved = await env.DB.prepare(
      "SELECT story_id FROM saved_stories WHERE username = 'active'"
    ).first();
    const verifiedSaved = await env.DB.prepare(
      "SELECT story_id FROM saved_stories WHERE username = 'verified'"
    ).first();

    expect(oldClaim).toBeNull();
    expect(activeClaim).not.toBeNull();
    expect(oldNotification).toBeNull();
    expect(oldAuthor).toBeNull();
    expect(oldClaimed).toBeNull();
    expect(verifiedClaim).not.toBeNull();
    expect(oldSaved).toBeNull();
    expect(activeSaved).not.toBeNull();
    expect(verifiedSaved).not.toBeNull();
  });

  it("applies each retention window independently", async () => {
    const now = 2_000_000_000;
    const day = (offset: number) =>
      new Date((now - offset * DAY) * 1000).toISOString().slice(0, 10);

    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO notifications (username, comment_id, author, created_at, dismissed_at) VALUES ('old', 10, 'x', ?, NULL)"
      ).bind(now - 31 * DAY),
      env.DB.prepare(
        "INSERT INTO notifications (username, comment_id, author, created_at, dismissed_at) VALUES ('old', 11, 'x', ?, NULL)"
      ).bind(now - 29 * DAY),
      env.DB.prepare(
        "INSERT INTO notifications (username, comment_id, author, created_at, dismissed_at) VALUES ('old', 12, 'x', ?, ?)"
      ).bind(now - 8 * DAY, now - 8 * DAY),
      env.DB.prepare(
        "INSERT INTO notifications (username, comment_id, author, created_at, dismissed_at) VALUES ('old', 13, 'x', ?, ?)"
      ).bind(now - 6 * DAY, now - 6 * DAY),
      env.DB.prepare("INSERT INTO cap_seen (username, comment_id, day) VALUES ('old', 20, ?)").bind(
        day(8)
      ),
      env.DB.prepare("INSERT INTO cap_seen (username, comment_id, day) VALUES ('old', 21, ?)").bind(
        day(6)
      ),
      env.DB.prepare(
        "INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed) VALUES ('old', 'inbox_story', 's1', ?, 1, 0)"
      ).bind(day(31)),
      env.DB.prepare(
        "INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed) VALUES ('old', 'inbox_story', 's2', ?, 1, 0)"
      ).bind(day(29)),
      env.DB.prepare(
        "INSERT INTO comment_authors (comment_id, author, checked_at) VALUES (30, 'old', ?)"
      ).bind(now - 31 * DAY),
      env.DB.prepare(
        "INSERT INTO comment_authors (comment_id, author, checked_at) VALUES (31, 'old', ?)"
      ).bind(now - 29 * DAY),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (40, 'old', ?)"
      ).bind(now - 91 * DAY),
      env.DB.prepare(
        "INSERT INTO claimed_stories (story_id, username, created_at_i) VALUES (70, 'old', ?)"
      ).bind(now - 91 * DAY),
      env.DB.prepare(
        "INSERT INTO claimed_stories (story_id, username, created_at_i) VALUES (71, 'old', ?)"
      ).bind(now - 89 * DAY),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (41, 'old', ?)"
      ).bind(now - 89 * DAY),
      env.DB.prepare(
        "INSERT INTO notify_dlq (comment_id, username, payload, created_at) VALUES (50, 'old', '{}', ?)"
      ).bind(now - 31 * DAY),
      env.DB.prepare(
        "INSERT INTO notify_dlq (comment_id, username, payload, created_at) VALUES (51, 'old', '{}', ?)"
      ).bind(now - 29 * DAY),
      env.DB.prepare(
        "INSERT INTO claim_proofs (token_hash, username, purpose, expires_at) VALUES ('expired', 'old', 'verify', ?)"
      ).bind(now - 1),
      env.DB.prepare(
        "INSERT INTO claim_proofs (token_hash, username, purpose, expires_at) VALUES ('future', 'old', 'verify', ?)"
      ).bind(now + 1),
      env.DB.prepare(
        "INSERT INTO pair_codes (username, code_hmac, pair_id, expires_at) VALUES ('pexpired', 'x', 'p1', ?)"
      ).bind(now - 1),
      env.DB.prepare(
        "INSERT INTO pair_codes (username, code_hmac, pair_id, expires_at) VALUES ('pfuture', 'x', 'p2', ?)"
      ).bind(now + 1),
      env.DB.prepare(
        "INSERT INTO claim_recoveries (username, requested_at, execute_after, proof_hash) VALUES ('rold', ?, ?, 'h')"
      ).bind(now - 3 * DAY, now - 2 * DAY),
      env.DB.prepare(
        "INSERT INTO claim_recoveries (username, requested_at, execute_after, proof_hash) VALUES ('rkeep', ?, ?, 'h')"
      ).bind(now - 2 * DAY, now - 60),
      env.DB.prepare("INSERT INTO rate_events (key, day, n) VALUES ('pair:user:old', ?, 1)").bind(
        day(3)
      ),
      env.DB.prepare("INSERT INTO rate_events (key, day, n) VALUES ('pair:user:old', ?, 1)").bind(
        day(1)
      ),
      env.DB.prepare(
        "INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed) VALUES ('push', 'push_hour', 'h1', ?, 1, 0)"
      ).bind(day(3)),
      env.DB.prepare(
        "INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed) VALUES ('push', 'push_hour', 'h2', ?, 1, 0)"
      ).bind(day(1)),
      env.DB.prepare(
        "INSERT INTO push_clicks (sig_hash, subscription_id, used_at) VALUES ('old-click', 1, ?)"
      ).bind(now - 3 * DAY),
      env.DB.prepare(
        "INSERT INTO push_clicks (sig_hash, subscription_id, used_at) VALUES ('keep-click', 1, ?)"
      ).bind(now - DAY),
      env.DB.prepare(
        "INSERT INTO push_dlq (subscription_id, username, notification_id, comment_id, payload, reason, created_at) VALUES (1, 'old', 60, 60, '{}', 'not_found', ?)"
      ).bind(now - 31 * DAY),
      env.DB.prepare(
        "INSERT INTO push_dlq (subscription_id, username, notification_id, comment_id, payload, reason, created_at) VALUES (1, 'old', 61, 61, '{}', 'not_found', ?)"
      ).bind(now - 29 * DAY),
      env.DB.prepare(
        "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, created_at) VALUES ('push', 'd', 'https://fcm.googleapis.com/wp/old', 'key', 'auth', ?)"
      ).bind(now - 91 * DAY),
      env.DB.prepare(
        "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, created_at) VALUES ('push', 'd', 'https://fcm.googleapis.com/wp/keep', 'key', 'auth', ?)"
      ).bind(now - 89 * DAY),
      env.DB.prepare(
        "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, created_at) VALUES ('push', 'd', 'https://fcm.googleapis.com/wp/delete', 'key', 'auth', ?)"
      ).bind(now - 366 * DAY),
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, last_seen_at, verified_at) VALUES ('vold', ?, ?, ?, ?)"
      ).bind(now, now, now, now),
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, last_seen_at, verified_at) VALUES ('vkeep', ?, ?, ?, ?)"
      ).bind(now, now, now, now),
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, last_seen_at) VALUES ('uold', ?, ?, ?)"
      ).bind(now, now, now),
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, last_seen_at) VALUES ('ukeep', ?, ?, ?)"
      ).bind(now, now, now),
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, last_seen_at) VALUES ('unused', ?, ?, ?)"
      ).bind(now - 8 * DAY, now - 8 * DAY, now - 8 * DAY),
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, last_seen_at, verified_at) VALUES ('vunused', ?, ?, ?, ?)"
      ).bind(now - 8 * DAY, now - 8 * DAY, now - 8 * DAY, now),
      env.DB.prepare(
        "INSERT INTO claim_tokens (token_hash, username, device_id, created_at, last_seen_at) VALUES ('v-old', 'vold', 'd', ?, ?)"
      ).bind(now - 181 * DAY, now - 181 * DAY),
      env.DB.prepare(
        "INSERT INTO claim_tokens (token_hash, username, device_id, created_at, last_seen_at) VALUES ('v-keep', 'vkeep', 'd', ?, ?)"
      ).bind(now - 179 * DAY, now - 179 * DAY),
      env.DB.prepare(
        "INSERT INTO claim_tokens (token_hash, username, device_id, created_at, last_seen_at) VALUES ('u-old', 'uold', 'd', ?, ?)"
      ).bind(now - 31 * DAY, now - 31 * DAY),
      env.DB.prepare(
        "INSERT INTO claim_tokens (token_hash, username, device_id, created_at, last_seen_at) VALUES ('u-keep', 'ukeep', 'd', ?, ?)"
      ).bind(now - 29 * DAY, now - 29 * DAY)
    ]);

    await prune(env, now);
    const exists = async (table: string, column: string, value: string | number) => {
      const row = await env.DB.prepare(`SELECT 1 AS present FROM ${table} WHERE ${column} = ?`)
        .bind(value)
        .first();
      return Boolean(row);
    };

    expect(await exists("notifications", "comment_id", 10)).toBe(false);
    expect(await exists("notifications", "comment_id", 12)).toBe(false);
    expect(await exists("notifications", "comment_id", 11)).toBe(true);
    expect(await exists("notifications", "comment_id", 13)).toBe(true);
    expect(await exists("cap_seen", "comment_id", 20)).toBe(false);
    expect(await exists("cap_seen", "comment_id", 21)).toBe(true);
    expect(await exists("cap_counters", "scope_id", "s1")).toBe(false);
    expect(await exists("cap_counters", "scope_id", "s2")).toBe(true);
    expect(await exists("comment_authors", "comment_id", 30)).toBe(false);
    expect(await exists("comment_authors", "comment_id", 31)).toBe(true);
    expect(await exists("claimed_comments", "comment_id", 40)).toBe(false);
    expect(await exists("claimed_comments", "comment_id", 41)).toBe(true);
    expect(await exists("claimed_stories", "story_id", 70)).toBe(false);
    expect(await exists("claimed_stories", "story_id", 71)).toBe(true);
    expect(await exists("notify_dlq", "comment_id", 50)).toBe(false);
    expect(await exists("notify_dlq", "comment_id", 51)).toBe(true);
    expect(await exists("claim_proofs", "token_hash", "expired")).toBe(false);
    expect(await exists("claim_proofs", "token_hash", "future")).toBe(true);
    expect(await exists("pair_codes", "username", "pexpired")).toBe(false);
    expect(await exists("pair_codes", "username", "pfuture")).toBe(true);
    expect(await exists("claim_recoveries", "username", "rold")).toBe(false);
    expect(await exists("claim_recoveries", "username", "rkeep")).toBe(true);
    expect(await exists("rate_events", "day", day(3))).toBe(false);
    expect(await exists("rate_events", "day", day(1))).toBe(true);
    expect(await exists("cap_counters", "scope_id", "h1")).toBe(false);
    expect(await exists("cap_counters", "scope_id", "h2")).toBe(true);
    expect(await exists("push_clicks", "sig_hash", "old-click")).toBe(false);
    expect(await exists("push_clicks", "sig_hash", "keep-click")).toBe(true);
    expect(await exists("push_dlq", "notification_id", 60)).toBe(false);
    expect(await exists("push_dlq", "notification_id", 61)).toBe(true);
    const disabledPush = await env.DB.prepare(
      "SELECT disabled_at FROM push_subs WHERE endpoint = 'https://fcm.googleapis.com/wp/old'"
    ).first<{ disabled_at: number | null }>();
    const activePush = await env.DB.prepare(
      "SELECT disabled_at FROM push_subs WHERE endpoint = 'https://fcm.googleapis.com/wp/keep'"
    ).first<{ disabled_at: number | null }>();
    expect(disabledPush?.disabled_at).toBeTypeOf("number");
    expect(activePush?.disabled_at).toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT endpoint FROM push_subs WHERE endpoint = 'https://fcm.googleapis.com/wp/delete'"
      ).first()
    ).toBeNull();
    expect(await exists("claim_tokens", "token_hash", "v-old")).toBe(false);
    expect(await exists("claim_tokens", "token_hash", "v-keep")).toBe(true);
    expect(await exists("claim_tokens", "token_hash", "u-old")).toBe(false);
    expect(await exists("claim_tokens", "token_hash", "u-keep")).toBe(true);
    expect(await exists("claims", "username", "unused")).toBe(false);
    expect(await exists("claims", "username", "vunused")).toBe(true);
  });

  it("releases topic state for idle unverified claims", async () => {
    const now = 2_000_000_000;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, last_seen_at) VALUES ('topic-old', ?, ?, ?)"
      ).bind(now - 40 * DAY, now - 40 * DAY, now - 40 * DAY),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('topic-old', 'ai')"
      ),
      env.DB.prepare(
        "INSERT INTO topic_pending (username, story_id, topic_id, score, enqueued_at) VALUES ('topic-old', 1, 'ai', 0.9, ?)"
      ).bind(now),
      env.DB.prepare(
        "INSERT INTO topic_notified (username, story_id, notified_at) VALUES ('topic-old', 2, ?)"
      ).bind(now),
      env.DB.prepare(
        "INSERT INTO topic_digests (username, window_start, story_count, created_at) VALUES ('topic-old', 0, 1, ?)"
      ).bind(now),
      env.DB.prepare(
        `INSERT INTO topic_digest_items
           (digest_id, username, story_id, topic_id, topic_label, score, rank)
         VALUES (
           (SELECT id FROM topic_digests WHERE username = 'topic-old'),
           'topic-old', 3, 'ai', 'AI', 0.9, 0
         )`
      ),
      env.DB.prepare(
        "INSERT INTO topic_dlq (story_id, topic_id, username, payload, attempts, created_at) VALUES (4, 'ai', 'topic-old', '{}', 1, ?)"
      ).bind(now),
      env.DB.prepare(
        "INSERT INTO topic_flush_leases (username, lease_until) VALUES ('topic-old', ?)"
      ).bind(now + 60)
    ]);

    await prune(env, now);

    const [claim, subscription, pending, digest, item, dlq, lease] = await Promise.all([
      env.DB.prepare("SELECT username FROM claims WHERE username = 'topic-old'").first(),
      env.DB.prepare(
        "SELECT topic_id FROM topic_subscriptions WHERE username = 'topic-old'"
      ).first(),
      env.DB.prepare("SELECT story_id FROM topic_pending WHERE username = 'topic-old'").first(),
      env.DB.prepare("SELECT id FROM topic_digests WHERE username = 'topic-old'").first(),
      env.DB.prepare(
        "SELECT story_id FROM topic_digest_items WHERE username = 'topic-old'"
      ).first(),
      env.DB.prepare("SELECT story_id FROM topic_dlq WHERE username = 'topic-old'").first(),
      env.DB.prepare("SELECT username FROM topic_flush_leases WHERE username = 'topic-old'").first()
    ]);

    expect([claim, subscription, pending, digest, item, dlq, lease]).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null
    ]);
  });
});
