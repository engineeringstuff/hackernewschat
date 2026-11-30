import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import localSeed from "../fixtures/d1/local.sql?raw";

const expectedTables = [
  "cap_counters",
  "cap_seen",
  "claim_proofs",
  "claim_recoveries",
  "claim_tokens",
  "claimed_comments",
  "claimed_stories",
  "claims",
  "comment_authors",
  "cursor",
  "live_metrics",
  "notifications",
  "notify_dlq",
  "notify_pending",
  "pair_codes",
  "purged_claims",
  "push_clicks",
  "push_dlq",
  "push_subs",
  "rate_events",
  "security_alerts",
  "watch_pending",
  "watch_seen",
  "watched_stories"
].sort();

const expectedIndexes = [
  "idx_cap_counters_day",
  "idx_cap_seen_day",
  "idx_claim_proofs_username",
  "idx_claim_tokens_username",
  "idx_claimed_comments_username",
  "idx_claimed_stories_username",
  "idx_comment_authors_checked_at",
  "idx_notifications_created_at",
  "idx_notifications_unread",
  "idx_notifications_username_created_at",
  "idx_notifications_username_dismissed_id",
  "idx_notify_pending_next_attempt_at",
  "idx_push_clicks_used_at",
  "idx_push_dlq_created_at",
  "idx_push_subs_device_id",
  "idx_push_subs_username",
  "idx_security_alerts_username_created_at",
  "idx_notifications_checked_at",
  "idx_notify_dlq_created_at",
  "idx_rate_events_day",
  "idx_claimed_comments_created_at_i",
  "idx_claimed_stories_created_at_i",
  "idx_claim_proofs_expires_at",
  "idx_pair_codes_expires_at",
  "idx_claim_recoveries_execute_after",
  "idx_notifications_dismissed_at",
  "idx_watch_pending_due_at",
  "idx_watch_seen_created_at",
  "idx_watched_stories_expires_at",
  "idx_watched_stories_story_id"
].sort();

describe("d1 migrations", () => {
  it("applies the full schema and indexes", async () => {
    const tables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'd1_%' ORDER BY name"
    ).all<{ name: string }>();
    expect(tables.results?.map((row) => row.name).sort()).toEqual(expectedTables);

    const indexes = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name"
    ).all<{ name: string }>();
    expect(indexes.results?.map((row) => row.name).sort()).toEqual(expectedIndexes);
  });

  it("seeds the cursor rows", async () => {
    const cursors = await env.DB.prepare(
      "SELECT name FROM cursor WHERE name IN ('notify_last_success', 'heartbeat', 'last_prune_at') ORDER BY name"
    ).all<{ name: string }>();

    expect(cursors.results?.map((row) => row.name)).toEqual([
      "heartbeat",
      "last_prune_at",
      "notify_last_success"
    ]);
  });

  it("applies the local D1 fixture", async () => {
    const statements = localSeed
      .split(";")
      .map((statement) => statement.trim())
      .filter(Boolean)
      .map((statement) => env.DB.prepare(statement));
    await env.DB.batch(statements);

    const claim = await env.DB.prepare("SELECT username FROM claims WHERE username = 'pg'").first<{
      username: string;
    }>();
    expect(claim?.username).toBe("pg");

    const notification = await env.DB.prepare(
      "SELECT author FROM notifications WHERE comment_id = 654321"
    ).first<{ author: string }>();
    expect(notification?.author).toBe("dang");
  });
});
