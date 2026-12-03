import { createExecutionContext, env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TOPICS, TOPIC_MODEL, topicConfigRevision } from "../src/shared/topics";
import { createApp } from "../src/worker/app";
import { cacheKey } from "../src/worker/cache";
import { loadTopicStats, renderTopicStatsPage } from "../src/worker/topics/stats";

const storyId = 7201;
const ai = TOPICS.find((topic) => topic.id === "ai");
const security = TOPICS.find((topic) => topic.id === "security");
if (!ai || !security) {
  throw new Error("Missing topic fixtures");
}

let origin = "";

function enabledEnv(): typeof env {
  return { ...env, TOPIC_CLASSIFY_ENABLED: "1" } as typeof env;
}

async function fetchApp(
  path: string,
  customEnv: typeof env = enabledEnv(),
  headers: Record<string, string> = {}
): Promise<Response> {
  return createApp().fetch(
    new Request(`${origin}${path}`, { headers }),
    customEnv,
    createExecutionContext()
  );
}

async function reset(): Promise<void> {
  await caches.default.delete(cacheKey(env.ENVIRONMENT, "snapshot", "topstories"));
  await caches.default.delete(cacheKey(env.ENVIRONMENT, "topic-stats"));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM story_topic_scores WHERE story_id = ?").bind(storyId),
    env.DB.prepare("DELETE FROM topic_subscriptions WHERE username LIKE 'stats-%'"),
    env.DB.prepare("DELETE FROM topic_digest_items WHERE username LIKE 'stats-%'"),
    env.DB.prepare("DELETE FROM topic_digests WHERE username LIKE 'stats-%'"),
    env.DB.prepare("DELETE FROM push_clicks WHERE sig_hash LIKE 'stats-%'")
  ]);
}

beforeEach(async () => {
  origin = `https://topics-pages-${crypto.randomUUID()}.example.com`;
  await reset();
  await env.LISTS.put(
    "lists/topstories.json",
    JSON.stringify({
      generatedAt: 1,
      items: [
        { id: storyId, title: "AI story", by: "pg", score: 10, descendants: 2 },
        { id: storyId + 1, title: "Other story", by: "pg", score: 5, descendants: 1 }
      ]
    })
  );
  await env.DB.prepare(
    `INSERT INTO story_topic_scores
       (story_id, topic_id, score, model, topic_revision, classified_at)
     VALUES (?, ?, 0.9, ?, ?, ?)`
  )
    .bind(storyId, ai.id, TOPIC_MODEL, ai.revision, Math.floor(Date.now() / 1000))
    .run();
});

afterEach(reset);

describe("topic pages", () => {
  it("renders the topic index and a filtered topic page", async () => {
    const index = await fetchApp("/topics");
    expect(index.status).toBe(200);
    const indexHtml = await index.text();
    expect(indexHtml).toContain("Browse by topic");
    expect(indexHtml).toContain('href="/topic/ai"');

    const page = await fetchApp("/topic/ai");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("AI story");
    expect(html).not.toContain("Other story");
    expect(html).toContain('href="/topic/ai"');
  });

  it("invalidates the topic page when ranks or snapshot metadata change", async () => {
    const first = await fetchApp("/topic/ai");
    expect(first.status).toBe(200);
    const firstEtag = first.headers.get("etag");
    expect(await first.text()).toContain('class="rank">1.</span>');

    await env.LISTS.put(
      "lists/topstories.json",
      JSON.stringify({
        generatedAt: 2,
        items: [
          { id: storyId + 2, title: "Unrelated story", by: "pg", score: 20, descendants: 1 },
          { id: storyId, title: "AI story", by: "pg", score: 10, descendants: 2 },
          { id: storyId + 1, title: "Other story", by: "pg", score: 5, descendants: 1 }
        ]
      })
    );
    await caches.default.delete(cacheKey(env.ENVIRONMENT, "snapshot", "topstories"));
    await caches.default.delete(
      cacheKey(env.ENVIRONMENT, "html", origin, "topic:ai", 1, topicConfigRevision(enabledEnv()))
    );

    const second = await fetchApp("/topic/ai");
    expect(second.status).toBe(200);
    expect(second.headers.get("etag")).not.toBe(firstEtag);
    expect(await second.text()).toContain('class="rank">2.</span>');
  });

  it("caches the topics index and updates counts when scores change", async () => {
    const first = await fetchApp("/topics");
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(await first.text()).toContain("1 page-1 story");

    const cached = await fetchApp("/topics", enabledEnv(), {
      "if-none-match": etag ?? ""
    });
    expect(cached.status).toBe(304);

    await env.DB.prepare(
      `INSERT INTO story_topic_scores
         (story_id, topic_id, score, model, topic_revision, classified_at)
       VALUES (?, 'security', 0.7, ?, ?, ?)`
    )
      .bind(storyId, TOPIC_MODEL, security.revision, Math.floor(Date.now() / 1000))
      .run();
    await caches.default.delete(cacheKey(env.ENVIRONMENT, "snapshot", "topstories"));
    await caches.default.delete(
      cacheKey(
        env.ENVIRONMENT,
        "html",
        origin,
        "topics-index",
        1,
        topicConfigRevision(enabledEnv())
      )
    );

    const second = await fetchApp("/topics");
    expect(second.status).toBe(200);
    expect(await second.text()).toMatch(/href="\/topic\/security"[\s\S]*?1 page-1 story/);
  });

  it("returns 404 for unknown topics and when topics are disabled", async () => {
    expect((await fetchApp("/topic/unknown")).status).toBe(404);
    expect((await fetchApp("/topics", env as typeof env)).status).toBe(404);
    expect((await fetchApp("/topic/ai", env as typeof env)).status).toBe(404);
  });

  it("shows the Topics navigation link only when enabled", async () => {
    const enabled = await fetchApp("/news");
    expect(await enabled.text()).toContain('href="/topics"');

    const disabled = await fetchApp("/news", env as typeof env);
    expect(await disabled.text()).not.toContain('href="/topics"');
  });

  it("renders read-only aggregate topic analytics", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES ('stats-one', 'ai'), ('stats-two', 'ai'), ('stats-one', 'security')"
      ),
      env.DB.prepare(
        `INSERT INTO story_topic_scores
           (story_id, topic_id, score, model, topic_revision, classified_at)
         VALUES (?, 'security', 0.7, ?, ?, ?)`
      ).bind(storyId, TOPIC_MODEL, security.revision, Math.floor(Date.now() / 1000)),
      env.DB.prepare(
        "INSERT INTO topic_digests (username, window_start, story_count, created_at, push_state) VALUES ('stats-one', 0, 1, 1, 'queued'), ('stats-two', 0, 1, 1, 'suppressed')"
      ),
      env.DB.prepare(
        `INSERT INTO topic_digest_items
           (digest_id, username, story_id, topic_id, topic_label, score, rank)
         SELECT id, username, 1, 'ai', 'AI', 0.9, 0 FROM topic_digests WHERE username = 'stats-one'`
      ),
      env.DB.prepare(
        "INSERT INTO push_clicks (sig_hash, subscription_id, used_at, kind) VALUES ('stats-topic', 1, 1, 'topic'), ('stats-reply', 1, 1, 'reply')"
      )
    ]);

    const stats = await loadTopicStats(env);
    const aiStats = stats.topics.find((topic) => topic.id === "ai");
    const securityStats = stats.topics.find((topic) => topic.id === "security");
    expect(aiStats).toMatchObject({
      subscribers: 2,
      scored: 1,
      badgeMatches: 1,
      notifyMatches: 1
    });
    expect(securityStats).toMatchObject({
      subscribers: 1,
      scored: 1,
      badgeMatches: 1,
      notifyMatches: 0
    });
    expect(stats.digests).toBe(2);
    expect(stats.digestItems).toBe(1);
    expect(stats.pushStates).toEqual(
      expect.arrayContaining([
        { state: "queued", count: 1 },
        { state: "suppressed", count: 1 }
      ])
    );
    expect(stats.clicks).toEqual(
      expect.arrayContaining([
        { kind: "reply", count: 1 },
        { kind: "topic", count: 1 }
      ])
    );

    const html = renderTopicStatsPage({ stats, siteOrigin: origin });
    expect(html).toContain("Topic stats");
    expect(html).toContain("Read-only");
    expect(html).toContain(">AI</a>");
    expect(html).toContain(">Security</a>");
  });

  it("renders topic stats for a verified session", async () => {
    const seeded = await SELF.fetch(
      `${origin}/api/dev/seed-session?username=stats-route&verified=1`,
      { method: "POST" }
    );
    const cookie = (seeded.headers.get("set-cookie") ?? "").match(/claim=[^;]+/)?.[0] ?? "";

    const response = await createApp().fetch(
      new Request(`${origin}/topics/stats`, { headers: { cookie } }),
      enabledEnv(),
      createExecutionContext()
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Topic stats");
  });

  it("requires a verified session for topic stats", async () => {
    const response = await fetchApp("/topics/stats");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/claim");
  });
});
