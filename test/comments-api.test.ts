import { SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" }
  });
}

const tree = {
  id: 777,
  type: "story",
  author: "pg",
  created_at_i: 1,
  title: "Live story",
  children: [
    {
      id: 10,
      type: "comment",
      author: "alice",
      created_at_i: 10,
      parent_id: 777,
      story_id: 777,
      text: "<p>ten</p>",
      children: [
        {
          id: 11,
          type: "comment",
          author: "bob",
          created_at_i: 11,
          parent_id: 10,
          story_id: 777,
          text: "<p>eleven</p>",
          children: []
        }
      ]
    },
    {
      id: 12,
      type: "comment",
      author: "carol",
      created_at_i: 12,
      parent_id: 777,
      story_id: 777,
      text: "<p>twelve</p>",
      children: []
    }
  ]
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("comments API", () => {
  it("serves a full conditional tree and named incremental comments", async () => {
    vi.stubGlobal("fetch", async () => json(tree));

    const full = await SELF.fetch("https://example.com/api/story/777/comments");
    expect(full.status).toBe(200);
    const etag = full.headers.get("ETag");
    expect(etag).toBeTypeOf("string");
    const fullBody = (await full.json()) as {
      total: number;
      lastCommentId: number;
      comments: Array<{ id: number }>;
    };
    expect(fullBody.total).toBe(3);
    expect(fullBody.lastCommentId).toBe(12);
    expect(fullBody.comments.map((comment) => comment.id)).toEqual([10, 11, 12]);

    const conditional = await SELF.fetch("https://example.com/api/story/777/comments", {
      headers: { "If-None-Match": etag as string }
    });
    expect(conditional.status).toBe(304);

    const summary = await SELF.fetch("https://example.com/api/story/777/comments?summary=1");
    expect(summary.status).toBe(200);
    expect(await summary.json()).toMatchObject({
      total: 3,
      lastCommentId: 12,
      truncated: false
    });
    expect(
      await (
        await SELF.fetch("https://example.com/api/story/777/comments?summary=1", {
          headers: { "If-None-Match": etag as string }
        })
      ).status
    ).toBe(304);

    const incremental = await SELF.fetch("https://example.com/api/story/777/comments?since=10");
    expect(incremental.status).toBe(200);
    expect(await incremental.json()).toMatchObject({
      count: 2,
      truncated: false,
      lastCommentId: 12
    });

    const fromZero = await SELF.fetch("https://example.com/api/story/777/comments?since=0");
    expect(fromZero.status).toBe(200);
    expect(((await fromZero.json()) as { count: number }).count).toBe(3);

    const invalid = await SELF.fetch("https://example.com/api/story/777/comments?since=nope");
    expect(invalid.status).toBe(400);
  });
});

describe("comments API limits", () => {
  it("bounds incremental windows and validates sinceTime", async () => {
    const children = Array.from({ length: 205 }, (_, index) => ({
      id: 1000 + index,
      type: "comment",
      author: "user",
      created_at_i: 100 + index,
      parent_id: 999,
      story_id: 999,
      text: "<p>x</p>",
      children: []
    }));
    vi.stubGlobal("fetch", async () =>
      json({ id: 999, type: "story", author: "pg", created_at_i: 1, children })
    );

    const invalid = await SELF.fetch(
      "https://example.com/api/story/999/comments?since=0&sinceTime=nope"
    );
    expect(invalid.status).toBe(400);

    const response = await SELF.fetch(
      "https://example.com/api/story/999/comments?since=0&sinceTime=100"
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      count: 200,
      truncated: true,
      lastCommentId: 1199,
      treeLastCommentId: 1204,
      treeTruncated: false
    });
  });

  it("returns 404 for a missing tree", async () => {
    vi.stubGlobal("fetch", async () => new Response("null", { status: 404 }));
    const response = await SELF.fetch("https://example.com/api/story/998/comments");
    expect(response.status).toBe(404);
  });
});
