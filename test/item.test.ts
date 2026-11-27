import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { cacheKey } from "../src/worker/cache";

const storyId = 4242;
const commentId = 4243;

const tree = {
  id: storyId,
  type: "story",
  created_at_i: 1,
  author: "pg",
  title: "Fixture story",
  children: [
    {
      id: commentId,
      type: "comment",
      created_at_i: 2,
      author: "dang",
      parent_id: storyId,
      story_id: storyId,
      text: "<p>Fixture comment</p>",
      children: []
    }
  ]
};

const story = {
  id: storyId,
  type: "story",
  by: "pg",
  title: "Fixture story",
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
    await caches.default.put(cacheKey("tree", storyId), cacheResponse(tree));
    await caches.default.put(cacheKey("item-story", storyId), cacheResponse(story));

    const first = await SELF.fetch(`https://example.com/item?id=${storyId}`);
    expect(first.status).toBe(200);

    const html = await first.text();
    expect(html).toContain("Fixture story");
    expect(html).toContain("Fixture comment");
    expect(html).toContain(`id="comment-${commentId}"`);
    expect(html).not.toContain("comments-data");

    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    await caches.default.delete(cacheKey("html", "item", storyId));

    const second = await SELF.fetch(`https://example.com/item?id=${storyId}`, {
      headers: {
        "if-none-match": etag as string
      }
    });

    expect(second.status).toBe(304);
  });
});
