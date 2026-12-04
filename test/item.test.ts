import { createExecutionContext, env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { TOPICS, TOPIC_MODEL, topicConfigRevision } from "../src/shared/topics";
import { createApp } from "../src/worker/app";
import { cacheKey } from "../src/worker/cache";
import { signPushClick } from "../src/shared/push";

const storyId = 4242;
const commentId = 4243;

const tree = {
  id: storyId,
  type: "story",
  created_at_i: 1,
  author: "pg",
  title: "Ask HN: What are you working on this week?",
  children: [
    {
      id: commentId,
      type: "comment",
      created_at_i: 2,
      author: "dang",
      parent_id: storyId,
      story_id: storyId,
      text: "<p>Postgres-backed side project</p>",
      children: []
    }
  ]
};

const story = {
  id: storyId,
  type: "story",
  by: "pg",
  title: "Ask HN: What are you working on this week?",
  score: 1,
  descendants: 1,
  time: 1
};

function cacheResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      "content-type": "application/json",
      "cache-control": "public, max-age=86400",
      "x-cached-at": String(Date.now())
    }
  });
}

describe("item route", () => {
  it("renders a cached tree and supports conditional requests", async () => {
    await caches.default.put(cacheKey(env.ENVIRONMENT, "tree", storyId), cacheResponse(tree));
    await caches.default.put(
      cacheKey(env.ENVIRONMENT, "item-story", storyId),
      cacheResponse(story)
    );

    const first = await SELF.fetch(`https://example.com/item?id=${storyId}`);
    expect(first.status).toBe(200);

    const html = await first.text();
    expect(html).toContain("Ask HN: What are you working on this week?");
    expect(html).toContain("Postgres-backed side project");
    expect(html).toContain(`id="comment-${commentId}"`);
    expect(html).not.toContain("comments-data");

    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    await caches.default.delete(cacheKey(env.ENVIRONMENT, "html", "item", storyId, "0"));

    const second = await SELF.fetch(`https://example.com/item?id=${storyId}`, {
      headers: {
        "if-none-match": etag as string
      }
    });

    expect(second.status).toBe(304);
  });

  it("renders topic badges on item pages when topics are enabled", async () => {
    const topicStoryId = 5252;
    const topicTree = { ...tree, id: topicStoryId, children: [] };
    const topicStory = { ...story, id: topicStoryId, title: "AI topic story", descendants: 0 };
    const ai = TOPICS.find((topic) => topic.id === "ai");
    if (!ai) {
      throw new Error("Missing ai topic");
    }

    await caches.default.put(
      cacheKey(env.ENVIRONMENT, "tree", topicStoryId),
      cacheResponse(topicTree)
    );
    await caches.default.put(
      cacheKey(env.ENVIRONMENT, "item-story", topicStoryId),
      cacheResponse(topicStory)
    );
    await env.DB.prepare(
      `INSERT INTO story_topic_scores
         (story_id, topic_id, score, model, topic_revision, classified_at)
       VALUES (?, 'ai', 0.91, ?, ?, 1)`
    )
      .bind(topicStoryId, TOPIC_MODEL, ai.revision)
      .run();

    const origin = "https://topics-item.example.com";
    const response = await createApp().fetch(
      new Request(`${origin}/item?id=${topicStoryId}`),
      { ...env, TOPIC_CLASSIFY_ENABLED: "1" } as typeof env,
      createExecutionContext()
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('href="/topic/ai"');
    expect(html).toContain('title="Hack and Chat topic: AI (91% match)"');
  });

  it("invalidates comment-page badges when the root story's topic scores change", async () => {
    const rootId = 5260;
    const cid = 5261;
    const commentTree = {
      id: cid,
      type: "comment",
      created_at_i: 2,
      author: "dang",
      parent_id: rootId,
      story_id: rootId,
      text: "<p>Postgres-backed side project</p>",
      children: []
    };
    const rootStory = {
      id: rootId,
      type: "story",
      by: "pg",
      title: "AI story",
      score: 1,
      descendants: 1,
      time: 1
    };
    const ai = TOPICS.find((topic) => topic.id === "ai");
    if (!ai) {
      throw new Error("Missing ai topic");
    }

    await caches.default.put(cacheKey(env.ENVIRONMENT, "tree", cid), cacheResponse(commentTree));
    await caches.default.put(
      cacheKey(env.ENVIRONMENT, "item-story", rootId),
      cacheResponse(rootStory)
    );
    await env.DB.prepare(
      `INSERT INTO story_topic_scores
         (story_id, topic_id, score, model, topic_revision, classified_at)
       VALUES (?, 'ai', 0.9, ?, ?, 1)`
    )
      .bind(rootId, TOPIC_MODEL, ai.revision)
      .run();

    const origin = "https://topics-comment.example.com";
    const enabled = { ...env, TOPIC_CLASSIFY_ENABLED: "1" } as typeof env;
    const first = await createApp().fetch(
      new Request(`${origin}/item?id=${cid}`),
      enabled,
      createExecutionContext()
    );
    expect(first.status).toBe(200);
    const firstEtag = first.headers.get("etag");
    expect(await first.text()).toContain('href="/topic/ai"');

    await env.DB.prepare(
      "UPDATE story_topic_scores SET score = 0.5, classified_at = 2 WHERE story_id = ? AND topic_id = 'ai'"
    )
      .bind(rootId)
      .run();
    const version = `${topicConfigRevision(enabled)}:0:0`;
    await caches.default.delete(cacheKey(env.ENVIRONMENT, "html", origin, "item", cid, version));

    const second = await createApp().fetch(
      new Request(`${origin}/item?id=${cid}`, {
        headers: { "if-none-match": firstEtag ?? "" }
      }),
      enabled,
      createExecutionContext()
    );
    expect(second.status).toBe(200);
    expect(await second.text()).not.toContain('href="/topic/ai"');
  });

  it("records signed push clicks and re-enables the subscription", async () => {
    await caches.default.put(cacheKey(env.ENVIRONMENT, "tree", storyId), cacheResponse(tree));
    await caches.default.put(
      cacheKey(env.ENVIRONMENT, "item-story", storyId),
      cacheResponse(story)
    );
    const inserted = await env.DB.prepare(
      `INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, disabled_at)
       VALUES ('alice', 'device', 'https://fcm.googleapis.com/wp/click', 'key', 'auth', 1)
       RETURNING id`
    ).run<{ id: number }>();
    const subscriptionId = inserted.results?.[0]?.id;
    expect(subscriptionId).toBeTypeOf("number");
    const expiresAt = Math.floor(Date.now() / 1000) + 60;
    const signature = await signPushClick(
      env,
      subscriptionId as number,
      expiresAt,
      storyId,
      commentId
    );

    const response = await SELF.fetch(
      `https://example.com/item?id=${storyId}&ref=push&sub=${subscriptionId}&sig=${signature}&exp=${expiresAt}&comment=${commentId}#comment-${commentId}`
    );
    expect(response.status).toBe(200);

    const row = await env.DB.prepare("SELECT last_used_at, disabled_at FROM push_subs WHERE id = ?")
      .bind(subscriptionId)
      .first<{ last_used_at: number | null; disabled_at: number | null }>();
    expect(row?.last_used_at).toBeTypeOf("number");
    expect(row?.disabled_at).toBeNull();
  });
});
