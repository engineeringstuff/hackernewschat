import { createExecutionContext, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TTL } from "../src/shared/config";
import { TOPIC_MODEL, TOPICS } from "../src/shared/topics";
import { createApp } from "../src/worker/app";
import { cacheKey } from "../src/worker/cache";

const storyId = 7101;
const ai = TOPICS.find((topic) => topic.id === "ai");
if (!ai) {
  throw new Error("Missing ai topic fixture");
}

const app = createApp();
let origin = "";

function topicEnv(overrides: Record<string, string> = {}): typeof env {
  return {
    ...env,
    TOPIC_CLASSIFY_ENABLED: "1",
    ...overrides
  } as typeof env;
}

async function setRevision(value: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO cursor (name, value) VALUES ('topics_revision', ?)
     ON CONFLICT(name) DO UPDATE SET value = excluded.value`
  )
    .bind(value)
    .run();
}

async function setScore(score: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO story_topic_scores (story_id, topic_id, score, model, topic_revision, classified_at)
     VALUES (?, ?, ?, ?, ?, 1)
     ON CONFLICT(story_id, topic_id) DO UPDATE SET
       score = excluded.score,
       model = excluded.model,
       topic_revision = excluded.topic_revision,
       classified_at = excluded.classified_at`
  )
    .bind(storyId, ai?.id, score, TOPIC_MODEL, ai?.revision)
    .run();
}

async function fetchNews(overrides: Record<string, string> = {}): Promise<Response> {
  return app.fetch(new Request(`${origin}/news`), topicEnv(overrides), createExecutionContext());
}

beforeEach(async () => {
  origin = `https://topics-cache-${crypto.randomUUID()}.example.com`;
  await caches.default.delete(cacheKey(env.ENVIRONMENT, "snapshot", "topstories"));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM story_topic_scores WHERE story_id = ?").bind(storyId),
    env.DB.prepare("DELETE FROM cursor WHERE name = 'topics_revision'")
  ]);
  await env.LISTS.put(
    "lists/topstories.json",
    JSON.stringify({ generatedAt: 1, items: [{ id: storyId, title: "AI story" }] })
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("list topic cache and ETag", () => {
  it("changes the ETag and badges when the list cache expires after a score change", async () => {
    const base = Date.now() + 10_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(base);

    await setRevision(1);
    await setScore(0.9);

    const first = await fetchNews();
    expect(first.status).toBe(200);
    const firstEtag = first.headers.get("etag");
    expect(firstEtag).toBeTruthy();
    expect(await first.text()).toContain('class="topic-badges"');

    await setScore(0.5);
    clock.mockReturnValue(base + TTL.listHtml * 1000 + 1);

    const second = await fetchNews();
    expect(second.status).toBe(200);
    expect(second.headers.get("etag")).not.toBe(firstEtag);
    expect(await second.text()).not.toContain('class="topic-badges"');
  });

  it("invalidates the list ETag/key for env-only threshold overrides", async () => {
    await setRevision(1);
    await setScore(0.8);

    const first = await fetchNews();
    expect(first.status).toBe(200);
    const firstEtag = first.headers.get("etag");
    expect(await first.text()).toContain('class="topic-badges"');

    const second = await fetchNews({
      TOPIC_BADGE_THRESHOLD: "0.95",
      TOPIC_NOTIFY_THRESHOLD: "0.96"
    });
    expect(second.status).toBe(200);
    expect(second.headers.get("etag")).not.toBe(firstEtag);
    expect(await second.text()).not.toContain('class="topic-badges"');
  });
});
