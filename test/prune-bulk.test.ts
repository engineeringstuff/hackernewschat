import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prune } from "../src/worker/prune";

const DAY = 86_400;

async function reset(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM claims"),
    env.DB.prepare("DELETE FROM claim_tokens"),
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
}

beforeEach(reset);
afterEach(reset);

describe("prune bulk release", () => {
  it("releases more than one batch of idle claims without exceeding D1 limits", async () => {
    const now = 2_000_000_000;
    const usernames = Array.from({ length: 55 }, (_, index) => `bulk-${index}`);
    await env.DB.batch(
      usernames.flatMap((username) => [
        env.DB.prepare(
          "INSERT INTO claims (username, created_at, notify_since, last_seen_at) VALUES (?, ?, ?, ?)"
        ).bind(username, now - 40 * DAY, now - 40 * DAY, now - 40 * DAY),
        env.DB.prepare(
          "INSERT INTO topic_subscriptions (username, topic_id) VALUES (?, 'ai')"
        ).bind(username)
      ])
    );

    await prune(env, now);
    await prune(env, now);

    const remaining = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM topic_subscriptions WHERE username LIKE 'bulk-%'"
    ).first<{ n: number }>();
    const claims = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM claims WHERE username LIKE 'bulk-%'"
    ).first<{ n: number }>();
    expect(remaining?.n).toBe(0);
    expect(claims?.n).toBe(0);
  });
});
