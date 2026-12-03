import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOPIC_CONFIG_DEFAULTS, TOPIC_MODEL, defineTopic } from "../src/shared/topics";
import { runTopicPrune } from "../src/worker/topics/prune";

const DAY = 86_400;
const config = { ...TOPIC_CONFIG_DEFAULTS, enabled: true };
const topic = defineTopic({
  id: "ai",
  label: "AI",
  instructions: "Is this about AI?",
  introducedAt: 0
});

async function reset(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM topic_digest_items"),
    env.DB.prepare("DELETE FROM topic_digests"),
    env.DB.prepare("DELETE FROM topic_notified"),
    env.DB.prepare("DELETE FROM topic_pending"),
    env.DB.prepare("DELETE FROM topic_subscriptions"),
    env.DB.prepare("DELETE FROM topic_flush_due"),
    env.DB.prepare("DELETE FROM topic_flush_leases"),
    env.DB.prepare("DELETE FROM topic_dlq"),
    env.DB.prepare("DELETE FROM topic_classification_failures"),
    env.DB.prepare("DELETE FROM story_topic_scores"),
    env.DB.prepare("DELETE FROM story_page1"),
    env.DB.prepare("DELETE FROM topic_classify_queue"),
    env.DB.prepare("DELETE FROM topic_fanout"),
    env.DB.prepare("DELETE FROM topic_jev_usage"),
    env.DB.prepare("DELETE FROM cursor WHERE name = 'topic_prune_at'")
  ]);
}

beforeEach(reset);
afterEach(reset);

describe("runTopicPrune", () => {
  it("prunes Jev usage older than 90 days", async () => {
    const now = Math.floor(Date.now() / 1000);
    const oldDay = new Date((now - 91 * DAY) * 1000).toISOString().slice(0, 10);
    const today = new Date(now * 1000).toISOString().slice(0, 10);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO topic_jev_usage (day, requests) VALUES (?, 1)").bind(oldDay),
      env.DB.prepare("INSERT INTO topic_jev_usage (day, requests) VALUES (?, 1)").bind(today)
    ]);

    await runTopicPrune(env, config, now);

    expect(
      await env.DB.prepare("SELECT day FROM topic_jev_usage WHERE day = ?").bind(oldDay).first()
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT day FROM topic_jev_usage WHERE day = ?").bind(today).first()
    ).not.toBeNull();
  });

  it("returns when disabled", async () => {
    await env.DB.prepare(
      `INSERT INTO topic_pending (username, story_id, topic_id, score, enqueued_at)
       VALUES ('old', 1, 'ai', 0.9, 0)`
    ).run();

    await runTopicPrune(env, { ...config, enabled: false }, 1_000_000);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM topic_pending").first<{ n: number }>()
    ).toMatchObject({ n: 1 });
  });

  it("respects the hourly prune throttle", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_prune_at', ?)").bind(
        now - 100
      ),
      env.DB.prepare(
        `INSERT INTO topic_pending (username, story_id, topic_id, score, enqueued_at)
         VALUES ('old', 1, 'ai', 0.9, 0)`
      )
    ]);

    await runTopicPrune(env, config, now);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM topic_pending").first<{ n: number }>()
    ).toMatchObject({ n: 1 });
  });

  it("alerts when the prune batch fails", async () => {
    const failingDb = new Proxy(env.DB, {
      get(target, property, receiver) {
        if (property === "batch") {
          return async () => {
            throw new Error("prune failed");
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
    vi.stubGlobal("fetch", async () => new Response("ok"));

    await runTopicPrune(
      { ...env, DB: failingDb, ALERT_WEBHOOK_URL: "https://alert.example" } as typeof env,
      config,
      1_000_000
    );

    expect(
      await env.DB.prepare(
        "SELECT name FROM cursor WHERE name = 'alert:topic_prune_failed'"
      ).first()
    ).not.toBeNull();
  });

  it("prunes old pending, digests, notifications, dlq, leases, failures, and scores", async () => {
    const now = 2_000_000_000;
    const digest = await env.DB.prepare(
      `INSERT INTO topic_digests (username, window_start, story_count, created_at)
       VALUES ('trim', 0, 1, ?) RETURNING id`
    )
      .bind(now - 31 * DAY)
      .first<{ id: number }>();

    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO topic_pending (username, story_id, topic_id, score, enqueued_at) VALUES ('trim', 1, 'ai', 0.9, ?)"
      ).bind(now - 2 * DAY),
      env.DB.prepare(
        "INSERT INTO topic_notified (username, story_id, notified_at) VALUES ('trim', 2, ?)"
      ).bind(now - 91 * DAY),
      env.DB.prepare(
        `INSERT INTO topic_digest_items
           (digest_id, username, story_id, topic_id, topic_label, score, rank)
         VALUES (?, 'trim', 3, 'ai', 'AI', 0.9, 0)`
      ).bind(digest?.id),
      env.DB.prepare(
        "INSERT INTO topic_dlq (story_id, topic_id, username, payload, attempts, created_at) VALUES (4, 'ai', 'trim', '{}', 1, ?)"
      ).bind(now - 31 * DAY),
      env.DB.prepare(
        "INSERT INTO topic_flush_leases (username, lease_until) VALUES ('trim', ?)"
      ).bind(now - 1),
      env.DB.prepare(
        `INSERT INTO topic_classification_failures
           (story_id, topic_id, topic_revision, model, attempts, next_attempt_at, terminal_at)
         VALUES (5, 'ai', ?, ?, 5, ?, ?)`
      ).bind(topic.revision, TOPIC_MODEL, now - 31 * DAY, now - 31 * DAY),
      env.DB.prepare(
        "INSERT INTO story_page1 (story_id, first_page1_at, is_page1, title) VALUES (6, ?, 0, 'Old')"
      ).bind(now - 31 * DAY),
      env.DB.prepare(
        `INSERT INTO story_topic_scores
           (story_id, topic_id, score, model, topic_revision, classified_at)
         VALUES (6, 'ai', 0.9, ?, ?, ?)`
      ).bind(TOPIC_MODEL, topic.revision, now - 31 * DAY)
    ]);

    await runTopicPrune(env, config, now);

    const counts = await Promise.all(
      [
        "topic_pending",
        "topic_notified",
        "topic_digest_items",
        "topic_digests",
        "topic_dlq",
        "topic_flush_leases",
        "topic_classification_failures",
        "story_topic_scores"
      ].map((table) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())
    );
    expect(counts.map((row) => row?.n)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);

    const story = await env.DB.prepare(
      "SELECT story_id FROM story_page1 WHERE story_id = 6"
    ).first();
    expect(story).not.toBeNull();
  });
});
