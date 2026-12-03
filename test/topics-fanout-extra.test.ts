import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TOPIC_CONFIG_DEFAULTS, defineTopic } from "../src/shared/topics";
import { runTopicFanout } from "../src/worker/topics/fanout";

const topic = defineTopic({
  id: "ai",
  label: "AI",
  instructions: "Is this about AI?",
  introducedAt: 0
});
const config = { ...TOPIC_CONFIG_DEFAULTS, enabled: true };

async function reset(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM story_page1"),
    env.DB.prepare("DELETE FROM topic_flush_due"),
    env.DB.prepare("DELETE FROM topic_fanout"),
    env.DB.prepare("DELETE FROM topic_pending"),
    env.DB.prepare("DELETE FROM topic_notified"),
    env.DB.prepare("DELETE FROM topic_subscriptions"),
    env.DB.prepare("DELETE FROM claims"),
    env.DB.prepare("DELETE FROM topic_dlq")
  ]);
}

beforeEach(reset);
afterEach(reset);

function failingOnceDb(): typeof env.DB {
  let failed = false;

  return new Proxy(env.DB, {
    get(target, property, receiver) {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (!failed) {
            failed = true;
            throw new Error("injected D1 failure");
          }
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

describe("topic fan-out branches", () => {
  it("chunks subscribers across ticks and advances the cursor", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, verified_at) VALUES ('fan1', unixepoch()), ('fan2', unixepoch())"
      ),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('fan1', 'ai'), ('fan2', 'ai')"
      ),
      env.DB.prepare(
        "INSERT INTO story_page1 (story_id, first_page1_at, is_page1, title, suppress_fanout) VALUES (9401, 0, 1, 'AI story', 0)"
      ),
      env.DB.prepare(
        "INSERT INTO topic_fanout (story_id, topic_id, score, cursor_username, attempts, next_attempt_at, created_at) VALUES (9401, 'ai', 0.9, '', 0, 0, 0)"
      )
    ]);
    const chunked = {
      ...config,
      fanoutChunkSize: 1,
      fanoutRecipientsPerTick: 10,
      fanoutIntervalSeconds: 0
    };

    await runTopicFanout(env, chunked, [topic]);
    const first = await env.DB.prepare("SELECT username FROM topic_pending ORDER BY username").all<{
      username: string;
    }>();
    expect(first.results).toEqual([{ username: "fan1" }]);
    const row = await env.DB.prepare(
      "SELECT cursor_username FROM topic_fanout WHERE story_id = 9401 AND topic_id = 'ai'"
    ).first<{ cursor_username: string }>();
    expect(row?.cursor_username).toBe("fan1");

    await runTopicFanout(env, chunked, [topic]);
    const second = await env.DB.prepare(
      "SELECT username FROM topic_pending ORDER BY username"
    ).all<{ username: string }>();
    expect(second.results).toEqual([{ username: "fan1" }, { username: "fan2" }]);
    const kept = await env.DB.prepare(
      "SELECT cursor_username FROM topic_fanout WHERE story_id = 9401 AND topic_id = 'ai'"
    ).first<{ cursor_username: string }>();
    expect(kept?.cursor_username).toBe("fan2");

    await runTopicFanout(env, chunked, [topic]);
    const remaining = await env.DB.prepare("SELECT story_id FROM topic_fanout").all();
    expect(remaining.results).toEqual([]);
  });

  it("drops rows for abandoned, suppressed, or removed-topic stories", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO story_page1 (story_id, first_page1_at, is_page1, title, suppress_fanout) VALUES (9402, 0, 0, 'Abandoned', 0)"
      ),
      env.DB.prepare(
        "INSERT INTO topic_fanout (story_id, topic_id, score, cursor_username, attempts, next_attempt_at, created_at) VALUES (9402, 'ai', 0.9, '', 0, 0, 0)"
      ),
      env.DB.prepare(
        "INSERT INTO story_page1 (story_id, first_page1_at, is_page1, title, suppress_fanout) VALUES (9403, 0, 1, 'Suppressed', 1)"
      ),
      env.DB.prepare(
        "INSERT INTO topic_fanout (story_id, topic_id, score, cursor_username, attempts, next_attempt_at, created_at) VALUES (9403, 'ai', 0.9, '', 0, 0, 0)"
      ),
      env.DB.prepare(
        "INSERT INTO story_page1 (story_id, first_page1_at, is_page1, title, suppress_fanout) VALUES (9404, 0, 1, 'Removed', 0)"
      ),
      env.DB.prepare(
        "INSERT INTO topic_fanout (story_id, topic_id, score, cursor_username, attempts, next_attempt_at, created_at) VALUES (9404, 'removed', 0.9, '', 0, 0, 0)"
      )
    ]);

    await runTopicFanout(env, config, [topic]);

    const rows = await env.DB.prepare("SELECT story_id FROM topic_fanout").all();
    const pending = await env.DB.prepare("SELECT story_id FROM topic_pending").all();
    expect(rows.results).toEqual([]);
    expect(pending.results).toEqual([]);
  });

  it("backs off and records a DLQ row when the pending batch fails", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO claims (username, verified_at) VALUES ('fan1', unixepoch())"),
      env.DB.prepare("INSERT INTO topic_subscriptions (username, topic_id) VALUES ('fan1', 'ai')"),
      env.DB.prepare(
        "INSERT INTO story_page1 (story_id, first_page1_at, is_page1, title, suppress_fanout) VALUES (9406, 0, 1, 'AI story', 0)"
      ),
      env.DB.prepare(
        "INSERT INTO topic_fanout (story_id, topic_id, score, cursor_username, attempts, next_attempt_at, created_at) VALUES (9406, 'ai', 0.9, '', 0, 0, 0)"
      )
    ]);

    const retryConfig = {
      ...config,
      fanoutMaxAttempts: 2,
      backoffBaseSeconds: 10,
      backoffMaxSeconds: 60
    };
    const failingEnv = { ...env, DB: failingOnceDb() } as typeof env;

    await runTopicFanout(failingEnv, retryConfig, [topic]);

    const first = await env.DB.prepare(
      "SELECT attempts, cursor_username, next_attempt_at FROM topic_fanout WHERE story_id = 9406"
    ).first<{ attempts: number; cursor_username: string; next_attempt_at: number }>();
    expect(first?.attempts).toBe(1);
    expect(first?.cursor_username).toBe("");
    expect(first?.next_attempt_at).toBeGreaterThan(now);
    expect(await env.DB.prepare("SELECT story_id FROM topic_pending").all()).toMatchObject({
      results: []
    });
    expect(await env.DB.prepare("SELECT story_id FROM topic_dlq").all()).toMatchObject({
      results: []
    });

    await env.DB.prepare(
      "UPDATE topic_fanout SET next_attempt_at = 0 WHERE story_id = 9406 AND topic_id = 'ai'"
    ).run();

    await runTopicFanout({ ...env, DB: failingOnceDb() } as typeof env, retryConfig, [topic]);

    expect(await env.DB.prepare("SELECT story_id FROM topic_fanout").all()).toMatchObject({
      results: []
    });
    const dlq = await env.DB.prepare(
      "SELECT username, payload, attempts FROM topic_dlq WHERE story_id = 9406 AND topic_id = 'ai'"
    ).first<{ username: string | null; payload: string; attempts: number }>();
    expect(dlq?.attempts).toBe(2);
    expect(dlq?.username).toBe("fan1");
    expect(JSON.parse(dlq?.payload ?? "{}")).toMatchObject({
      cursor: "fan1",
      error: "injected D1 failure"
    });
  });

  it("does not schedule a count-triggered flush inside the minimum digest gap", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO claims (username, verified_at) VALUES ('fangap', unixepoch())"),
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('fangap', 'ai')"
      ),
      env.DB.prepare(
        "INSERT INTO story_page1 (story_id, first_page1_at, is_page1, title, suppress_fanout) VALUES (9407, 0, 1, 'AI story', 0)"
      ),
      env.DB.prepare(
        "INSERT INTO topic_fanout (story_id, topic_id, score, cursor_username, attempts, next_attempt_at, created_at) VALUES (9407, 'ai', 0.9, '', 0, 0, 0)"
      ),
      env.DB.prepare(
        `INSERT INTO topic_digests (username, window_start, story_count, created_at)
         VALUES ('fangap', 0, 1, ?)`
      ).bind(now - 60),
      env.DB.prepare(
        `INSERT INTO topic_pending
           (username, story_id, topic_id, score, story_title, enqueued_at)
         VALUES
           ('fangap', 9510, 'ai', 0.9, 'One', 0),
           ('fangap', 9511, 'ai', 0.9, 'Two', 0),
           ('fangap', 9512, 'ai', 0.9, 'Three', 0),
           ('fangap', 9513, 'ai', 0.9, 'Four', 0),
           ('fangap', 9514, 'ai', 0.9, 'Five', 0)`
      )
    ]);

    await runTopicFanout(env, config, [topic]);

    const due = await env.DB.prepare(
      "SELECT due_at FROM topic_flush_due WHERE username = 'fangap'"
    ).first<{ due_at: number }>();
    expect(due?.due_at).toBeGreaterThanOrEqual(now + config.digestMinGapSeconds - 60);
  });

  it("clears deferred_until when a higher score arrives", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO claims (username, verified_at) VALUES ('fan1', unixepoch())"),
      env.DB.prepare("INSERT INTO topic_subscriptions (username, topic_id) VALUES ('fan1', 'ai')"),
      env.DB.prepare(
        "INSERT INTO story_page1 (story_id, first_page1_at, is_page1, title, suppress_fanout) VALUES (9405, 0, 1, 'AI story', 0)"
      ),
      env.DB.prepare(
        "INSERT INTO topic_fanout (story_id, topic_id, score, cursor_username, attempts, next_attempt_at, created_at) VALUES (9405, 'ai', 0.95, '', 0, 0, 0)"
      ),
      env.DB.prepare(
        `INSERT INTO topic_pending
           (username, story_id, topic_id, score, story_title, story_url, story_author, enqueued_at, deferred_until)
         VALUES ('fan1', 9405, 'ai', 0.8, 'AI story', NULL, 'pg', ?, ?)`
      ).bind(now, now + 3600)
    ]);

    await runTopicFanout(env, config, [topic]);

    const row = await env.DB.prepare(
      "SELECT score, deferred_until, topic_id FROM topic_pending WHERE username = 'fan1' AND story_id = 9405"
    ).first<{ score: number; deferred_until: number | null; topic_id: string }>();
    expect(row).toMatchObject({ score: 0.95, deferred_until: null, topic_id: "ai" });
  });
});
