import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("runTopicFlush", () => {
  it("turns a pending candidate into one digest, item, and delivery marker", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at, prefs_json) VALUES ('flush1', unixepoch(), '{}')"
      ),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('flush1', 'ai')"
      ),
      env.DB.prepare(
        `INSERT INTO story_topic_scores
           (story_id, topic_id, score, model, topic_revision, classified_at)
         VALUES (9501, 'ai', 0.9, ?, ?, 0)`
      ).bind(TOPIC_MODEL, topic.revision),
      env.DB.prepare(
        `INSERT INTO topic_pending
           (username, story_id, topic_id, score, story_title, story_url, story_author, enqueued_at)
         VALUES ('flush1', 9501, 'ai', 0.9, 'AI story', NULL, 'pg', unixepoch() - 901)`
      )
    ]);

    await runTopicFlush(env, config, [topic]);

    const digest = await env.DB.prepare(
      "SELECT username, story_count, push_state FROM topic_digests"
    ).first<{ username: string; story_count: number; push_state: string }>();
    expect(digest).toMatchObject({
      username: "flush1",
      story_count: 1,
      push_state: "pending"
    });

    const items = await env.DB.prepare(
      "SELECT story_id, topic_id, topic_label, story_title FROM topic_digest_items"
    ).all<{
      story_id: number;
      topic_id: string;
      topic_label: string;
      story_title: string;
    }>();
    expect(items.results).toEqual([
      {
        story_id: 9501,
        topic_id: "ai",
        topic_label: "AI",
        story_title: "AI story"
      }
    ]);

    const notified = await env.DB.prepare(
      "SELECT story_id FROM topic_notified WHERE username = 'flush1'"
    ).all<{ story_id: number }>();
    expect(notified.results).toEqual([{ story_id: 9501 }]);

    const pending = await env.DB.prepare(
      "SELECT story_id FROM topic_pending WHERE username = 'flush1'"
    ).all();
    expect(pending.results).toEqual([]);

    const due = await env.DB.prepare(
      "SELECT username FROM topic_flush_due WHERE username = 'flush1'"
    ).first();
    expect(due).toBeNull();
  });

  it("flushes a user selected from the due queue", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at, prefs_json) VALUES ('flushdue', unixepoch(), '{}')"
      ),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('flushdue', 'ai')"
      ),
      env.DB.prepare(
        `INSERT INTO story_topic_scores
           (story_id, topic_id, score, model, topic_revision, classified_at)
         VALUES (9502, 'ai', 0.9, ?, ?, 0)`
      ).bind(TOPIC_MODEL, topic.revision),
      env.DB.prepare(
        `INSERT INTO topic_pending
           (username, story_id, topic_id, score, story_title, story_url, story_author, enqueued_at)
         VALUES ('flushdue', 9502, 'ai', 0.9, 'AI story', NULL, 'pg', ?)`
      ).bind(now - 901),
      env.DB.prepare("INSERT INTO topic_flush_due (username, due_at) VALUES ('flushdue', ?)").bind(
        now - 1
      )
    ]);

    await runTopicFlush(env, config, [topic]);

    const digest = await env.DB.prepare(
      "SELECT story_count FROM topic_digests WHERE username = 'flushdue'"
    ).first<{ story_count: number }>();
    expect(digest?.story_count).toBe(1);
    expect(
      await env.DB.prepare(
        "SELECT username FROM topic_flush_due WHERE username = 'flushdue'"
      ).first()
    ).toBeNull();
  });

  it("defers eligible candidates beyond the digest cap", async () => {
    const now = Math.floor(Date.now() / 1000);
    const stories = [9601, 9602, 9603, 9604, 9605, 9606];
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at, prefs_json) VALUES ('overflow', unixepoch(), '{}')"
      ),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('overflow', 'ai')"
      ),
      ...stories.flatMap((storyId, index) => {
        const score = 0.99 - index * 0.01;
        return [
          env.DB.prepare(
            `INSERT INTO story_topic_scores
               (story_id, topic_id, score, model, topic_revision, classified_at)
             VALUES (?, 'ai', ?, ?, ?, ?)`
          ).bind(storyId, score, TOPIC_MODEL, topic.revision, now),
          env.DB.prepare(
            `INSERT INTO topic_pending
               (username, story_id, topic_id, score, story_title, story_url, story_author, enqueued_at)
             VALUES ('overflow', ?, 'ai', ?, 'Story', NULL, 'pg', ?)`
          ).bind(storyId, score, now - 901)
        ];
      })
    ]);

    await runTopicFlush(env, config, [topic]);

    const digest = await env.DB.prepare(
      "SELECT story_count FROM topic_digests WHERE username = 'overflow'"
    ).first<{ story_count: number }>();
    expect(digest?.story_count).toBe(5);

    const items = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM topic_digest_items WHERE username = 'overflow'"
    ).first<{ n: number }>();
    expect(items?.n).toBe(5);

    const pending = await env.DB.prepare(
      "SELECT story_id FROM topic_pending WHERE username = 'overflow'"
    ).all<{ story_id: number }>();
    expect(pending.results).toEqual([{ story_id: 9606 }]);

    const due = await env.DB.prepare(
      "SELECT due_at FROM topic_flush_due WHERE username = 'overflow'"
    ).first<{ due_at: number }>();
    expect(due?.due_at).toBeGreaterThan(now);
  });

  it("does not create a second digest inside the minimum gap", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at, prefs_json) VALUES ('flushgap', unixepoch(), '{}')"
      ),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('flushgap', 'ai')"
      ),
      env.DB.prepare(
        `INSERT INTO topic_digests (username, window_start, story_count, created_at)
         VALUES ('flushgap', ?, 1, ?)`
      ).bind(now, now - 60),
      env.DB.prepare(
        `INSERT INTO topic_pending
           (username, story_id, topic_id, score, story_title, story_url, story_author, enqueued_at)
         VALUES ('flushgap', 9504, 'ai', 0.9, 'AI story', NULL, 'pg', ?)`
      ).bind(now - 901),
      env.DB.prepare("INSERT INTO topic_flush_due (username, due_at) VALUES ('flushgap', 0)")
    ]);

    await runTopicFlush(env, config, [topic]);

    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM topic_digests WHERE username = 'flushgap'"
      ).first<{ n: number }>()
    ).toMatchObject({ n: 1 });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM topic_pending WHERE username = 'flushgap'"
      ).first<{ n: number }>()
    ).toMatchObject({ n: 1 });

    const due = await env.DB.prepare(
      "SELECT due_at FROM topic_flush_due WHERE username = 'flushgap'"
    ).first<{ due_at: number }>();
    expect(due?.due_at).toBeGreaterThan(now);
  });

  it("honors the count trigger before the digest window", async () => {
    const now = Math.floor(Date.now() / 1000);
    const countConfig = {
      ...config,
      digestMaxStories: 1,
      digestMinGapSeconds: 0,
      digestWindowSeconds: 900
    };
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at, prefs_json) VALUES ('flushcount', unixepoch(), '{}')"
      ),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('flushcount', 'ai')"
      ),
      env.DB.prepare(
        `INSERT INTO story_topic_scores
           (story_id, topic_id, score, model, topic_revision, classified_at)
         VALUES (9505, 'ai', 0.9, ?, ?, 0), (9506, 'ai', 0.9, ?, ?, 0)`
      ).bind(TOPIC_MODEL, topic.revision, TOPIC_MODEL, topic.revision),
      env.DB.prepare(
        `INSERT INTO topic_pending
           (username, story_id, topic_id, score, story_title, enqueued_at)
         VALUES ('flushcount', 9505, 'ai', 0.9, 'One', ?), ('flushcount', 9506, 'ai', 0.9, 'Two', ?)`
      ).bind(now - 100, now - 100)
    ]);

    await runTopicFlush(env, countConfig, [topic]);

    const due = await env.DB.prepare(
      "SELECT due_at FROM topic_flush_due WHERE username = 'flushcount'"
    ).first<{ due_at: number }>();
    expect(due?.due_at).toBeLessThanOrEqual(now + 120);
  });

  it("applies per-topic notify thresholds during flush", async () => {
    const now = Math.floor(Date.now() / 1000);
    const strict = defineTopic({
      id: "ai",
      label: "AI",
      instructions: "Is this about AI?",
      notifyThreshold: 0.95,
      introducedAt: 0
    });
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at, prefs_json) VALUES ('flushstrict', unixepoch(), '{}')"
      ),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('flushstrict', 'ai')"
      ),
      env.DB.prepare(
        `INSERT INTO story_topic_scores
           (story_id, topic_id, score, model, topic_revision, classified_at)
         VALUES (9503, 'ai', 0.9, ?, ?, 0)`
      ).bind(TOPIC_MODEL, strict.revision),
      env.DB.prepare(
        `INSERT INTO topic_pending
           (username, story_id, topic_id, score, story_title, story_url, story_author, enqueued_at)
         VALUES ('flushstrict', 9503, 'ai', 0.9, 'AI story', NULL, 'pg', ?)`
      ).bind(now - 901)
    ]);

    await runTopicFlush(env, config, [strict]);

    expect(
      await env.DB.prepare("SELECT id FROM topic_digests WHERE username = 'flushstrict'").first()
    ).toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT story_id FROM topic_pending WHERE username = 'flushstrict'"
      ).first()
    ).toBeNull();
  });

  it("does not flush unverified users", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO claims (username, verified_at) VALUES ('unverified', NULL)"),
      env.DB.prepare(
        `INSERT INTO topic_pending
           (username, story_id, topic_id, score, story_title, story_url, story_author, enqueued_at)
         VALUES ('unverified', 9701, 'ai', 0.9, 'Story', NULL, 'pg', unixepoch())`
      )
    ]);

    await runTopicFlush(env, config, [topic]);

    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM topic_digests WHERE username = 'unverified'"
      ).first<{ n: number }>()
    ).toMatchObject({ n: 0 });
    expect(
      await env.DB.prepare("SELECT story_id FROM topic_pending WHERE username = 'unverified'").all<{
        story_id: number;
      }>()
    ).toMatchObject({ results: [{ story_id: 9701 }] });
  });

  it("returns immediately when disabled", async () => {
    await expect(
      runTopicFlush(env, { ...config, enabled: false }, [topic])
    ).resolves.toBeUndefined();
  });

  it("skips a user whose flush lease is active", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at) VALUES ('flushlease', unixepoch())"
      ),
      env.DB.prepare("INSERT INTO topic_flush_due (username, due_at) VALUES ('flushlease', 0)"),
      env.DB.prepare(
        "INSERT INTO topic_flush_leases (username, lease_until) VALUES ('flushlease', ?)"
      ).bind(now + 60)
    ]);

    await runTopicFlush(env, config, [topic]);

    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM topic_digests WHERE username = 'flushlease'"
      ).first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("leaves deferred candidates pending", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at, prefs_json) VALUES ('flushdefer', unixepoch(), '{}')"
      ),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('flushdefer', 'ai')"
      ),
      env.DB.prepare(
        `INSERT INTO topic_pending
           (username, story_id, topic_id, score, story_title, enqueued_at, deferred_until)
         VALUES ('flushdefer', 9507, 'ai', 0.9, 'Story', 0, ?)`
      ).bind(now + 3_600),
      env.DB.prepare("INSERT INTO topic_flush_due (username, due_at) VALUES ('flushdefer', 0)")
    ]);

    await runTopicFlush(env, config, [topic]);

    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM topic_digests WHERE username = 'flushdefer'"
      ).first<{ n: number }>()
    ).toMatchObject({ n: 0 });
    expect(
      await env.DB.prepare(
        "SELECT story_id FROM topic_pending WHERE username = 'flushdefer'"
      ).first()
    ).not.toBeNull();
  });

  it("deletes pending when a due user is no longer verified", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO claims (username, verified_at) VALUES ('flushunverified', NULL)"),
      env.DB.prepare(
        `INSERT INTO topic_pending (username, story_id, topic_id, score, enqueued_at)
         VALUES ('flushunverified', 9508, 'ai', 0.9, 0)`
      ),
      env.DB.prepare("INSERT INTO topic_flush_due (username, due_at) VALUES ('flushunverified', 0)")
    ]);

    await runTopicFlush(env, config, [topic]);

    expect(
      await env.DB.prepare(
        "SELECT story_id FROM topic_pending WHERE username = 'flushunverified'"
      ).first()
    ).toBeNull();
  });

  it("respects the daily digest limit", async () => {
    const now = Math.floor(Date.now() / 1000);
    const dailyConfig = { ...config, digestMinGapSeconds: 0 };
    const digests = Array.from({ length: 24 }, (_, index) =>
      env.DB.prepare(
        `INSERT INTO topic_digests (username, window_start, story_count, created_at)
         VALUES ('flushdaily', ?, 1, ?)`
      ).bind(index, now - 60)
    );
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at, prefs_json) VALUES ('flushdaily', unixepoch(), '{}')"
      ),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('flushdaily', 'ai')"
      ),
      env.DB.prepare(
        `INSERT INTO topic_pending (username, story_id, topic_id, score, enqueued_at)
         VALUES ('flushdaily', 9509, 'ai', 0.9, 0)`
      ),
      env.DB.prepare("INSERT INTO topic_flush_due (username, due_at) VALUES ('flushdaily', 0)"),
      ...digests
    ]);

    await runTopicFlush(env, dailyConfig, [topic]);

    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM topic_digests WHERE username = 'flushdaily'"
      ).first<{ n: number }>()
    ).toMatchObject({ n: 24 });
  });

  it("alerts when a user flush fails", async () => {
    const failingDb = new Proxy(env.DB, {
      get(target, property, receiver) {
        if (property === "prepare") {
          return (sql: string) => {
            if (sql.includes("FROM claims")) {
              throw new Error("claims unavailable");
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
    vi.stubGlobal("fetch", async () => new Response("ok"));
    const failingEnv = {
      ...env,
      DB: failingDb,
      ALERT_WEBHOOK_URL: "https://alert.example"
    } as typeof env;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at) VALUES ('flushfail', unixepoch())"
      ),
      env.DB.prepare(
        `INSERT INTO topic_pending (username, story_id, topic_id, score, enqueued_at)
         VALUES ('flushfail', 9510, 'ai', 0.9, 0)`
      ),
      env.DB.prepare("INSERT INTO topic_flush_due (username, due_at) VALUES ('flushfail', 0)")
    ]);

    await runTopicFlush(failingEnv, config, [topic]);

    expect(
      await env.DB.prepare(
        "SELECT name FROM cursor WHERE name = 'alert:topic_flush_failed'"
      ).first()
    ).not.toBeNull();
  });

  it("removes a due row when the user has no pending candidates", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at) VALUES ('flushnone', unixepoch())"
      ),
      env.DB.prepare("INSERT INTO topic_flush_due (username, due_at) VALUES ('flushnone', 0)")
    ]);

    await runTopicFlush(env, config, [topic]);

    expect(
      await env.DB.prepare(
        "SELECT username FROM topic_flush_due WHERE username = 'flushnone'"
      ).first()
    ).toBeNull();
  });
});
