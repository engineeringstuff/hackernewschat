import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TOPIC_CONFIG_DEFAULTS, TOPIC_MODEL, defineTopic } from "../src/shared/topics";
import { runTopicFlush } from "../src/worker/topics/flush";

const topic = defineTopic({
  id: "ai",
  label: "AI",
  instructions: "Is this about AI?",
  introducedAt: 0
});
const config = { ...TOPIC_CONFIG_DEFAULTS, enabled: true };

async function reset(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM topic_digest_items"),
    env.DB.prepare("DELETE FROM topic_digests"),
    env.DB.prepare("DELETE FROM topic_notified"),
    env.DB.prepare("DELETE FROM topic_pending"),
    env.DB.prepare("DELETE FROM topic_flush_due"),
    env.DB.prepare("DELETE FROM topic_flush_leases"),
    env.DB.prepare("DELETE FROM topic_subscriptions"),
    env.DB.prepare("DELETE FROM story_topic_scores"),
    env.DB.prepare("DELETE FROM story_page1"),
    env.DB.prepare("DELETE FROM claims"),
    env.DB.prepare("DELETE FROM topic_fanout"),
    env.DB.prepare("DELETE FROM topic_classify_queue")
  ]);
}

beforeEach(reset);
afterEach(reset);

async function seed(options: {
  username: string;
  storyId: number;
  mutes?: string[];
  subscribed?: boolean;
  revision?: string;
  notified?: boolean;
}): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const statements = [
    env.DB.prepare(
      "INSERT INTO claims (username, verified_at, prefs_json) VALUES (?, unixepoch(), ?)"
    ).bind(options.username, JSON.stringify({ mutes: options.mutes ?? [] })),
    env.DB.prepare(
      `INSERT INTO story_topic_scores
         (story_id, topic_id, score, model, topic_revision, classified_at)
       VALUES (?, 'ai', 0.9, ?, ?, ?)`
    ).bind(options.storyId, TOPIC_MODEL, options.revision ?? topic.revision, now),
    env.DB.prepare(
      `INSERT INTO topic_pending
         (username, story_id, topic_id, score, story_title, story_url, story_author, enqueued_at)
       VALUES (?, ?, 'ai', 0.9, 'AI story', NULL, 'pg', ?)`
    ).bind(options.username, options.storyId, now - 901)
  ];
  if (options.subscribed !== false) {
    statements.push(
      env.DB.prepare("INSERT INTO topic_subscriptions (username, topic_id) VALUES (?, 'ai')").bind(
        options.username
      )
    );
  }
  if (options.notified) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO topic_notified (username, story_id, notified_at) VALUES (?, ?, ?)"
      ).bind(options.username, options.storyId, now)
    );
  }
  await env.DB.batch(statements);
}

describe("topic flush branches", () => {
  it("rejects muted authors", async () => {
    await seed({ username: "muted", storyId: 9801, mutes: ["pg"] });
    await runTopicFlush(env, config, [topic]);
    const pending = await env.DB.prepare(
      "SELECT story_id FROM topic_pending WHERE username = 'muted'"
    ).all();
    const digests = await env.DB.prepare(
      "SELECT id FROM topic_digests WHERE username = 'muted'"
    ).all();
    expect(pending.results).toEqual([]);
    expect(digests.results).toEqual([]);
  });

  it("rejects unsubscribed users", async () => {
    await seed({ username: "unsub", storyId: 9802, subscribed: false });
    await runTopicFlush(env, config, [topic]);
    const pending = await env.DB.prepare(
      "SELECT story_id FROM topic_pending WHERE username = 'unsub'"
    ).all();
    expect(pending.results).toEqual([]);
  });

  it("defers stale scores instead of dropping them", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seed({ username: "deferred", storyId: 9803, revision: "old" });
    await runTopicFlush(env, config, [topic]);
    const pending = await env.DB.prepare(
      "SELECT deferred_until FROM topic_pending WHERE username = 'deferred'"
    ).all<{ deferred_until: number | null }>();
    expect(pending.results).toHaveLength(1);
    expect(pending.results?.[0]?.deferred_until).toBeGreaterThan(now);
  });

  it("rejects already-notified stories", async () => {
    await seed({ username: "notified", storyId: 9804, notified: true });
    await runTopicFlush(env, config, [topic]);
    const pending = await env.DB.prepare(
      "SELECT story_id FROM topic_pending WHERE username = 'notified'"
    ).all();
    expect(pending.results).toEqual([]);
  });

  it("resumes an empty digest in the current window", async () => {
    const now = Math.floor(Date.now() / 1000);
    const windowStart = Math.floor(now / config.digestWindowSeconds) * config.digestWindowSeconds;
    await seed({ username: "empty", storyId: 9805 });
    await env.DB.prepare(
      "INSERT INTO topic_digests (username, window_start, story_count, created_at) VALUES ('empty', ?, 0, ?)"
    )
      .bind(windowStart, now)
      .run();

    await runTopicFlush(env, config, [topic]);

    const digest = await env.DB.prepare(
      "SELECT story_count FROM topic_digests WHERE username = 'empty'"
    ).first<{ story_count: number }>();
    const pending = await env.DB.prepare(
      "SELECT story_id FROM topic_pending WHERE username = 'empty'"
    ).all();
    expect(digest?.story_count).toBe(1);
    expect(pending.results).toEqual([]);
  });

  it("respects the minimum digest gap", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seed({ username: "gap", storyId: 9806 });
    await env.DB.prepare(
      "INSERT INTO topic_digests (username, window_start, story_count, created_at) VALUES ('gap', 0, 1, ?)"
    )
      .bind(now - 100)
      .run();

    await runTopicFlush(env, config, [topic]);

    const digests = await env.DB.prepare(
      "SELECT id FROM topic_digests WHERE username = 'gap'"
    ).all();
    const pending = await env.DB.prepare(
      "SELECT story_id FROM topic_pending WHERE username = 'gap'"
    ).all();
    expect(digests.results).toHaveLength(1);
    expect(pending.results).toHaveLength(1);
  });

  it("rejects a story whose only topic was removed", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at, prefs_json) VALUES ('removed', unixepoch(), '{}')"
      ),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('removed', 'security')"
      ),
      env.DB.prepare(
        `INSERT INTO story_topic_scores
           (story_id, topic_id, score, model, topic_revision, classified_at)
         VALUES (9807, 'security', 0.9, ?, ?, ?)`
      ).bind(TOPIC_MODEL, topic.revision, now),
      env.DB.prepare(
        `INSERT INTO topic_pending
           (username, story_id, topic_id, score, story_title, story_url, story_author, enqueued_at)
         VALUES ('removed', 9807, 'security', 0.9, 'Security story', NULL, 'pg', ?)`
      ).bind(now - 901)
    ]);

    await runTopicFlush(env, config, [topic]);

    const pending = await env.DB.prepare(
      "SELECT story_id FROM topic_pending WHERE username = 'removed'"
    ).all();
    expect(pending.results).toEqual([]);
  });

  it("honors the daily digest limit", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seed({ username: "daily", storyId: 9808 });
    await env.DB.batch(
      Array.from({ length: 24 }, (_, index) =>
        env.DB.prepare(
          "INSERT INTO topic_digests (username, window_start, story_count, created_at) VALUES ('daily', ?, 1, ?)"
        ).bind(index + 1, now - 100)
      )
    );

    await runTopicFlush(env, config, [topic]);

    const digests = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM topic_digests WHERE username = 'daily'"
    ).first<{ n: number }>();
    const pending = await env.DB.prepare(
      "SELECT story_id FROM topic_pending WHERE username = 'daily'"
    ).all();
    expect(digests?.n).toBe(24);
    expect(pending.results).toHaveLength(1);
  });
});
