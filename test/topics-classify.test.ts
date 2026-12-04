import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOPIC_CONFIG_DEFAULTS, defineTopic } from "../src/shared/topics";
import { reconcileTopicQueue, runTopicClassification } from "../src/worker/topics/classify";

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
    env.DB.prepare("DELETE FROM story_topic_scores"),
    env.DB.prepare("DELETE FROM topic_classification_failures"),
    env.DB.prepare("DELETE FROM topic_fanout"),
    env.DB.prepare("DELETE FROM topic_classify_queue"),
    env.DB.prepare("DELETE FROM topic_dlq"),
    env.DB.prepare(
      "DELETE FROM cursor WHERE name IN ('topics_revision','topic_jev_requests','topic_jev_input_tokens','topic_jev_output_tokens','topic_jev_last_success_at')"
    ),
    env.DB.prepare("DELETE FROM topic_jev_usage")
  ]);
}

beforeEach(reset);
afterEach(async () => {
  vi.unstubAllGlobals();
  await reset();
});

describe("topic classification", () => {
  it("stores the score, marks the story, and enqueues fan-out", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO story_page1
           (story_id, first_page1_at, is_page1, title, suppress_fanout)
         VALUES (9201, 0, 1, 'AI story', 0)`
      ),
      env.DB.prepare(
        "INSERT INTO topic_classify_queue (story_id, next_attempt_at, created_at) VALUES (9201, 0, 0)"
      )
    ]);

    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            model: "jev-1.13.0",
            answers: { ai: { type: "noul", noul: 0.9 } },
            usage: { input_tokens: 120, output_tokens: 8 }
          }),
          { headers: { "content-type": "application/json" } }
        )
    );

    await runTopicClassification(env, config, [topic]);

    const score = await env.DB.prepare(
      "SELECT score FROM story_topic_scores WHERE story_id = 9201"
    ).first<{ score: number }>();
    expect(score?.score).toBeCloseTo(0.9);

    const fanout = await env.DB.prepare("SELECT story_id, topic_id FROM topic_fanout").all<{
      story_id: number;
      topic_id: string;
    }>();
    expect(fanout.results).toEqual([{ story_id: 9201, topic_id: "ai" }]);

    const story = await env.DB.prepare(
      "SELECT fanout_enqueued_at FROM story_page1 WHERE story_id = 9201"
    ).first<{ fanout_enqueued_at: number | null }>();
    expect(story?.fanout_enqueued_at).toEqual(expect.any(Number));

    const queue = await env.DB.prepare(
      "SELECT story_id FROM topic_classify_queue WHERE story_id = 9201"
    ).first();
    expect(queue).toBeNull();

    const metrics = await env.DB.prepare(
      "SELECT name, value FROM cursor WHERE name LIKE 'topic_jev_%'"
    ).all<{ name: string; value: number }>();
    const values = Object.fromEntries((metrics.results ?? []).map((row) => [row.name, row.value]));
    expect(values.topic_jev_requests).toBe(1);
    expect(values.topic_jev_input_tokens).toBe(120);
    expect(values.topic_jev_output_tokens).toBe(8);
    expect(values.topic_jev_last_success_at).toBeGreaterThan(0);

    const today = new Date().toISOString().slice(0, 10);
    expect(
      await env.DB.prepare(
        "SELECT requests, input_tokens, output_tokens FROM topic_jev_usage WHERE day = ?"
      )
        .bind(today)
        .first<{ requests: number; input_tokens: number; output_tokens: number }>()
    ).toMatchObject({ requests: 1, input_tokens: 120, output_tokens: 8 });
  });

  it("records a failure and backs off on provider errors", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO story_page1
           (story_id, first_page1_at, is_page1, title, suppress_fanout)
         VALUES (9202, 0, 1, 'AI story', 0)`
      ),
      env.DB.prepare(
        "INSERT INTO topic_classify_queue (story_id, next_attempt_at, created_at) VALUES (9202, 0, 0)"
      )
    ]);

    vi.stubGlobal("fetch", async () => new Response("nope", { status: 503 }));

    await runTopicClassification(env, config, [topic]);

    const failure = await env.DB.prepare(
      "SELECT attempts, terminal_at, next_attempt_at FROM topic_classification_failures WHERE story_id = 9202"
    ).first<{ attempts: number; terminal_at: number | null; next_attempt_at: number }>();
    expect(failure?.attempts).toBe(1);
    expect(failure?.terminal_at).toBeNull();
    expect(failure?.next_attempt_at).toBeGreaterThan(Math.floor(Date.now() / 1000));

    const queue = await env.DB.prepare(
      "SELECT next_attempt_at FROM topic_classify_queue WHERE story_id = 9202"
    ).first<{ next_attempt_at: number }>();
    expect(queue?.next_attempt_at).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("classifies with keywords without calling Jev", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO story_page1
           (story_id, first_page1_at, is_page1, title, suppress_fanout)
         VALUES (9207, 0, 1, 'AI story', 0)`
      ),
      env.DB.prepare(
        "INSERT INTO topic_classify_queue (story_id, next_attempt_at, created_at) VALUES (9207, 0, 0)"
      )
    ]);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await runTopicClassification({ ...env, TOPIC_CLASSIFIER: "keywords" } as typeof env, config, [
      topic
    ]);

    const score = await env.DB.prepare(
      "SELECT score FROM story_topic_scores WHERE story_id = 9207 AND topic_id = 'ai'"
    ).first<{ score: number }>();
    expect(score?.score).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(
      await env.DB.prepare("SELECT value FROM cursor WHERE name = 'topic_jev_requests'").first()
    ).toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT story_id, topic_id FROM topic_fanout WHERE story_id = 9207"
      ).first()
    ).toMatchObject({ story_id: 9207, topic_id: "ai" });
  });

  it("bumps the badge revision once per classification tick", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO story_page1
           (story_id, first_page1_at, is_page1, title, suppress_fanout)
         VALUES (9203, 0, 1, 'AI story one', 0), (9204, 0, 1, 'AI story two', 0)`
      ),
      env.DB.prepare(
        "INSERT INTO topic_classify_queue (story_id, next_attempt_at, created_at) VALUES (9203, 0, 0), (9204, 0, 0)"
      )
    ]);

    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            model: "jev-1.13.0",
            answers: { ai: { type: "noul", noul: 0.9 } }
          }),
          { headers: { "content-type": "application/json" } }
        )
    );

    await runTopicClassification(env, config, [topic]);

    const revision = await env.DB.prepare(
      "SELECT value FROM cursor WHERE name = 'topics_revision'"
    ).first<{ value: number }>();
    expect(revision?.value).toBe(1);
  });

  it("reconciles current page-1 stories with missing scores", async () => {
    await env.DB.prepare(
      `INSERT INTO story_page1
         (story_id, first_page1_at, is_page1, title, suppress_fanout)
       VALUES (9301, 0, 1, 'AI story', 0)`
    ).run();

    await reconcileTopicQueue(env, config, [topic]);

    const queue = await env.DB.prepare("SELECT story_id FROM topic_classify_queue").all<{
      story_id: number;
    }>();
    expect(queue.results).toEqual([{ story_id: 9301 }]);
  });
});
