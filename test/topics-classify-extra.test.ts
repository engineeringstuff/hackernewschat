import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOPIC_CONFIG_DEFAULTS, TOPIC_MODEL, defineTopic } from "../src/shared/topics";
import { runTopicClassification } from "../src/worker/topics/classify";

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
    env.DB.prepare("DELETE FROM cursor WHERE name LIKE 'topic_jev_%'")
  ]);
}

async function seedStory(storyId: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO story_page1 (story_id, first_page1_at, is_page1, title, suppress_fanout)
       VALUES (?, 0, 1, 'AI story', 0)`
    ).bind(storyId),
    env.DB.prepare(
      "INSERT INTO topic_classify_queue (story_id, next_attempt_at, created_at) VALUES (?, 0, 0)"
    ).bind(storyId)
  ]);
}

function scoreResponse(score = 0.9): Response {
  return new Response(
    JSON.stringify({
      model: TOPIC_MODEL,
      answers: { ai: { type: "noul", noul: score } }
    }),
    { headers: { "content-type": "application/json" } }
  );
}

beforeEach(reset);
afterEach(async () => {
  vi.unstubAllGlobals();
  await reset();
});

describe("topic classification branches", () => {
  it("does not DLQ terminal failures for topics outside the current taxonomy", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seedStory(9811);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO story_topic_scores
           (story_id, topic_id, score, model, topic_revision, classified_at)
         VALUES (9811, 'ai', 0.9, ?, ?, ?)`
      ).bind(TOPIC_MODEL, topic.revision, now),
      env.DB.prepare(
        `INSERT INTO topic_classification_failures
           (story_id, topic_id, topic_revision, model, attempts, next_attempt_at, terminal_at, last_error)
         VALUES (9811, 'removed', 'removed-revision', ?, 5, 0, ?, 'boom')`
      ).bind(TOPIC_MODEL, now)
    ]);

    await runTopicClassification(env, config, [topic]);

    const dlq = await env.DB.prepare(
      "SELECT story_id, topic_id FROM topic_dlq WHERE story_id = 9811"
    ).all<{ story_id: number; topic_id: string }>();
    expect(dlq.results).toEqual([]);
    const failures = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM topic_classification_failures WHERE story_id = 9811"
    ).first<{ n: number }>();
    expect(failures?.n).toBe(0);
  });

  it("re-scores on a model upgrade without re-notifying a fanned-out story", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO story_page1
           (story_id, first_page1_at, is_page1, title, suppress_fanout, fanout_enqueued_at)
         VALUES (9815, 0, 1, 'AI story', 0, ?)`
      ).bind(now),
      env.DB.prepare(
        "INSERT INTO topic_classify_queue (story_id, next_attempt_at, created_at) VALUES (9815, 0, 0)"
      ),
      env.DB.prepare(
        `INSERT INTO story_topic_scores
           (story_id, topic_id, score, model, topic_revision, classified_at)
         VALUES (9815, 'ai', 0.9, 'old-model', ?, ?)`
      ).bind(topic.revision, now)
    ]);
    vi.stubGlobal("fetch", async () => scoreResponse(0.9));

    await runTopicClassification(env, config, [topic]);

    const score = await env.DB.prepare(
      "SELECT model FROM story_topic_scores WHERE story_id = 9815 AND topic_id = 'ai'"
    ).first<{ model: string }>();
    expect(score?.model).toBe(TOPIC_MODEL);

    const fanout = await env.DB.prepare(
      "SELECT story_id FROM topic_fanout WHERE story_id = 9815"
    ).all();
    expect(fanout.results).toEqual([]);
  });

  it("applies per-topic notify thresholds at fan-out", async () => {
    const strict = defineTopic({
      id: "ai",
      label: "AI",
      instructions: "Is this about AI?",
      notifyThreshold: 0.95,
      introducedAt: 0
    });
    await seedStory(9813);
    vi.stubGlobal("fetch", async () => scoreResponse(0.9));

    await runTopicClassification(env, config, [strict]);

    const score = await env.DB.prepare(
      "SELECT score, topic_revision FROM story_topic_scores WHERE story_id = 9813"
    ).first<{ score: number; topic_revision: string }>();
    expect(score?.score).toBeCloseTo(0.9);
    expect(score?.topic_revision).toBe(strict.revision);

    const fanout = await env.DB.prepare(
      "SELECT story_id, topic_id FROM topic_fanout WHERE story_id = 9813"
    ).all<{ story_id: number; topic_id: string }>();
    expect(fanout.results).toEqual([]);
  });

  it("fans out above a per-topic notify threshold", async () => {
    const strict = defineTopic({
      id: "ai",
      label: "AI",
      instructions: "Is this about AI?",
      notifyThreshold: 0.95,
      introducedAt: 0
    });
    await seedStory(9814);
    vi.stubGlobal("fetch", async () => scoreResponse(0.96));

    await runTopicClassification(env, config, [strict]);

    const fanout = await env.DB.prepare(
      "SELECT story_id, topic_id FROM topic_fanout WHERE story_id = 9814"
    ).all<{ story_id: number; topic_id: string }>();
    expect(fanout.results).toEqual([{ story_id: 9814, topic_id: "ai" }]);
  });

  it("does not abandon stories when the taxonomy is empty", async () => {
    await seedStory(9201);
    await runTopicClassification(env, config, []);
    const queue = await env.DB.prepare("SELECT story_id FROM topic_classify_queue").all<{
      story_id: number;
    }>();
    const story = await env.DB.prepare(
      "SELECT fanout_enqueued_at FROM story_page1 WHERE story_id = 9201"
    ).first<{ fanout_enqueued_at: number | null }>();
    const scores = await env.DB.prepare("SELECT COUNT(*) AS n FROM story_topic_scores").first<{
      n: number;
    }>();
    expect(queue.results).toEqual([{ story_id: 9201 }]);
    expect(story?.fanout_enqueued_at).toBeNull();
    expect(scores?.n).toBe(0);
  });

  it("moves terminal failures to the topic DLQ", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seedStory(9202);
    await env.DB.prepare(
      `INSERT INTO topic_classification_failures
         (story_id, topic_id, topic_revision, model, attempts, next_attempt_at, terminal_at, last_error)
       VALUES (9202, 'ai', ?, ?, 5, ?, ?, 'failed')`
    )
      .bind(topic.revision, TOPIC_MODEL, now, now)
      .run();

    await runTopicClassification(env, config, [topic]);

    const dlq = await env.DB.prepare("SELECT story_id FROM topic_dlq").all<{ story_id: number }>();
    const story = await env.DB.prepare(
      "SELECT fanout_enqueued_at FROM story_page1 WHERE story_id = 9202"
    ).first<{ fanout_enqueued_at: number | null }>();
    const queue = await env.DB.prepare("SELECT story_id FROM topic_classify_queue").all();
    const failures = await env.DB.prepare(
      "SELECT story_id FROM topic_classification_failures"
    ).all();
    expect(dlq.results).toEqual([{ story_id: 9202 }]);
    expect(story?.fanout_enqueued_at).toEqual(expect.any(Number));
    expect(queue.results).toEqual([]);
    expect(failures.results).toEqual([]);
  });

  it("stops at the per-tick request budget", async () => {
    await seedStory(9203);
    await seedStory(9204);
    vi.stubGlobal("fetch", async () => scoreResponse());

    await runTopicClassification(env, { ...config, jevRequestsPerTick: 1 }, [topic]);

    const scores = await env.DB.prepare("SELECT story_id FROM story_topic_scores").all<{
      story_id: number;
    }>();
    const queue = await env.DB.prepare("SELECT story_id FROM topic_classify_queue").all<{
      story_id: number;
    }>();
    expect(scores.results).toEqual([{ story_id: 9203 }]);
    expect(queue.results).toEqual([{ story_id: 9204 }]);
  });

  it("reclassifies a stale topic revision", async () => {
    await seedStory(9207);
    await env.DB.prepare(
      `INSERT INTO story_topic_scores
         (story_id, topic_id, score, model, topic_revision, classified_at)
       VALUES (9207, 'ai', 0.1, ?, 'old', 0)`
    )
      .bind(TOPIC_MODEL)
      .run();
    vi.stubGlobal("fetch", async () => scoreResponse());

    await runTopicClassification(env, config, [topic]);

    const score = await env.DB.prepare(
      "SELECT score, topic_revision FROM story_topic_scores WHERE story_id = 9207"
    ).first<{ score: number; topic_revision: string }>();
    expect(score?.score).toBeCloseTo(0.9);
    expect(score?.topic_revision).toBe(topic.revision);
  });

  it("opens the provider circuit and stops calling Jev", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('topic_jev_failures', 9) ON CONFLICT(name) DO UPDATE SET value = 9"
      ),
      env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('topic_jev_open_until', 0) ON CONFLICT(name) DO UPDATE SET value = 0"
      )
    ]);
    await seedStory(9205);
    vi.stubGlobal("fetch", async () => new Response("nope", { status: 401 }));

    await runTopicClassification(env, config, [topic]);

    const open = await env.DB.prepare(
      "SELECT value FROM cursor WHERE name = 'topic_jev_open_until'"
    ).first<{ value: number }>();
    expect(open?.value).toBeGreaterThan(now);

    await seedStory(9206);
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      return scoreResponse();
    });
    await runTopicClassification(env, config, [topic]);

    const queue = await env.DB.prepare(
      "SELECT next_attempt_at FROM topic_classify_queue WHERE story_id = 9206"
    ).first<{ next_attempt_at: number }>();
    const failures = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM topic_classification_failures WHERE story_id = 9206"
    ).first<{ n: number }>();
    expect(calls).toBe(0);
    expect(failures?.n).toBe(0);
    expect(queue?.next_attempt_at).toBeGreaterThanOrEqual(now + 59);
  });
});
