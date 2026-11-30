import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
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

    await caches.default.delete(cacheKey(env.ENVIRONMENT, "html", "item", storyId));

    const second = await SELF.fetch(`https://example.com/item?id=${storyId}`, {
      headers: {
        "if-none-match": etag as string
      }
    });

    expect(second.status).toBe(304);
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
