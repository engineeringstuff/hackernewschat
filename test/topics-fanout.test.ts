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

describe("runTopicFanout", () => {
  it("creates candidates for verified subscribers only and completes the row", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO claims (username, verified_at)
         VALUES ('fan1', unixepoch()), ('fan2', unixepoch()), ('fan3', NULL)`
      ),
      env.DB.prepare(
        `INSERT INTO topic_subscriptions (username, topic_id)
         VALUES ('fan1', 'ai'), ('fan2', 'ai'), ('fan3', 'ai')`
      ),
      env.DB.prepare(
        `INSERT INTO story_page1
           (story_id, first_page1_at, is_page1, title, suppress_fanout)
         VALUES (9401, 0, 1, 'AI story', 0)`
      ),
      env.DB.prepare(
        `INSERT INTO topic_fanout
           (story_id, topic_id, score, cursor_username, attempts, next_attempt_at, created_at)
         VALUES (9401, 'ai', 0.9, '', 0, 0, 0)`
      )
    ]);

    await runTopicFanout(env, config, [topic]);

    const pending = await env.DB.prepare(
      "SELECT username, story_id, topic_id, story_title FROM topic_pending ORDER BY username"
    ).all<{
      username: string;
      story_id: number;
      topic_id: string;
      story_title: string;
    }>();
    expect(pending.results).toEqual([
      { username: "fan1", story_id: 9401, topic_id: "ai", story_title: "AI story" },
      { username: "fan2", story_id: 9401, topic_id: "ai", story_title: "AI story" }
    ]);

    const remaining = await env.DB.prepare("SELECT story_id FROM topic_fanout").all();
    expect(remaining.results).toEqual([]);

    const due = await env.DB.prepare(
      "SELECT username, due_at FROM topic_flush_due ORDER BY username"
    ).all<{ username: string; due_at: number }>();
    expect(due.results?.map((row) => row.username)).toEqual(["fan1", "fan2"]);
    expect(due.results?.every((row) => row.due_at > 0)).toBe(true);
  });
});
