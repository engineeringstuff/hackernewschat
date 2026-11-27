import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { cacheKey } from "../src/worker/cache";

describe("html cache", () => {
  it("keeps / and /news as separate cache variants", async () => {
    await caches.default.delete(cacheKey("snapshot", "topstories"));
    await caches.default.delete(cacheKey("html", "list:topstories:home", 1));
    await caches.default.delete(cacheKey("html", "list:topstories:news", 1));

    const items = [{ id: 1, title: "Story 1" }];
    await env.LISTS.put("lists/topstories.json", JSON.stringify({ generatedAt: 1, items }));

    const home = await SELF.fetch("https://example.com/");
    const news = await SELF.fetch("https://example.com/news");
    const homeHtml = await home.text();
    const newsHtml = await news.text();

    expect(home.status).toBe(200);
    expect(news.status).toBe(200);
    expect(homeHtml).toContain('<link rel="canonical" href="/"');
    expect(newsHtml).toContain('<link rel="canonical" href="/news"');
    expect(home.headers.get("etag")).not.toBe(news.headers.get("etag"));
  });

  it("keeps the list ETag stable when only generatedAt changes", async () => {
    const items = [{ id: 1, title: "Story 1" }];
    const clear = async () => {
      await caches.default.delete(cacheKey("snapshot", "topstories"));
      await caches.default.delete(cacheKey("html", "list:topstories:news", 1));
    };

    await clear();
    await env.LISTS.put("lists/topstories.json", JSON.stringify({ generatedAt: 1, items }));

    const first = await SELF.fetch("https://example.com/news");
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    await clear();
    await env.LISTS.put("lists/topstories.json", JSON.stringify({ generatedAt: 999, items }));

    const second = await SELF.fetch("https://example.com/news", {
      headers: {
        "if-none-match": etag as string
      }
    });

    expect(second.status).toBe(304);
  });

  it("returns 304 for a matching list ETag", async () => {
    await caches.default.delete(cacheKey("snapshot", "topstories"));
    await caches.default.delete(cacheKey("html", "list:topstories:news", 2));

    const items = Array.from({ length: 31 }, (_, index) => ({
      id: index + 1,
      title: `Story ${index + 1}`
    }));

    await env.LISTS.put("lists/topstories.json", JSON.stringify({ generatedAt: 1, items }));

    const first = await SELF.fetch("https://example.com/news?p=2");
    expect(first.status).toBe(200);

    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const second = await SELF.fetch("https://example.com/news?p=2", {
      headers: {
        "if-none-match": etag as string
      }
    });

    expect(second.status).toBe(304);
  });
});
