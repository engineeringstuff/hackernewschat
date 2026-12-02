import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { cacheKey, cachedResponse } from "../src/worker/cache";

describe("html cache", () => {
  it("isolates cache keys by environment", () => {
    expect(cacheKey("production", "html", "item", 1).url).not.toBe(
      cacheKey("staging", "html", "item", 1).url
    );
  });

  it("keeps / and /news as separate cache variants", async () => {
    await caches.default.delete(cacheKey(env.ENVIRONMENT, "snapshot", "topstories"));
    await caches.default.delete(
      cacheKey(env.ENVIRONMENT, "html", "https://example.com", "list:topstories:home", 1)
    );
    await caches.default.delete(
      cacheKey(env.ENVIRONMENT, "html", "https://example.com", "list:topstories:news", 1)
    );

    const items = [{ id: 1, title: "Story 1" }];
    await env.LISTS.put("lists/topstories.json", JSON.stringify({ generatedAt: 1, items }));

    const home = await SELF.fetch("https://example.com/");
    const news = await SELF.fetch("https://example.com/news");
    const homeHtml = await home.text();
    const newsHtml = await news.text();

    expect(home.status).toBe(200);
    expect(news.status).toBe(200);
    expect(homeHtml).toContain('<link rel="canonical" href="https://example.com/"');
    expect(newsHtml).toContain('<link rel="canonical" href="https://example.com/"');
    expect(home.headers.get("etag")).not.toBe(news.headers.get("etag"));
  });

  it("scopes cached HTML to the development request origin", async () => {
    const items = [{ id: 1, title: "Story 1" }];
    for (const origin of ["https://a.example.com", "https://b.example.com"]) {
      await caches.default.delete(
        cacheKey(env.ENVIRONMENT, "html", origin, "list:topstories:home", 1)
      );
    }
    await caches.default.delete(cacheKey(env.ENVIRONMENT, "snapshot", "topstories"));
    await env.LISTS.put("lists/topstories.json", JSON.stringify({ generatedAt: 1, items }));

    const first = await SELF.fetch("https://a.example.com/");
    const second = await SELF.fetch("https://b.example.com/");

    expect(await first.text()).toContain('<link rel="canonical" href="https://a.example.com/"');
    expect(await second.text()).toContain('<link rel="canonical" href="https://b.example.com/"');
  });

  it("keeps the list ETag stable when only generatedAt changes", async () => {
    const items = [{ id: 1, title: "Story 1" }];
    const clear = async () => {
      await caches.default.delete(cacheKey(env.ENVIRONMENT, "snapshot", "topstories"));
      await caches.default.delete(
        cacheKey(env.ENVIRONMENT, "html", "https://example.com", "list:topstories:news", 1)
      );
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

  it("serves a stale cached response with no-store when the loader fails", async () => {
    const key = cacheKey(env.ENVIRONMENT, "stale-test");
    await caches.default.delete(key);
    await caches.default.put(
      key,
      new Response("cached body", {
        headers: {
          "cache-control": "public, max-age=86400",
          "x-cached-at": String(Date.now() - 120_000)
        }
      })
    );

    const response = await cachedResponse(key, 60, () =>
      Promise.reject(new Error("upstream down"))
    );

    expect(await response.text()).toBe("cached body");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-cached-at")).toBeNull();
  });

  it("returns 304 for a matching list ETag", async () => {
    await caches.default.delete(cacheKey(env.ENVIRONMENT, "snapshot", "topstories"));
    await caches.default.delete(
      cacheKey(env.ENVIRONMENT, "html", "https://example.com", "list:topstories:news", 2)
    );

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

describe("cache single-flight", () => {
  it("loads a missing key once for concurrent readers", async () => {
    const key = cacheKey(env.ENVIRONMENT, `single-flight-${crypto.randomUUID()}`);
    let calls = 0;
    const load = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response("value");
    };

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => cachedResponse(key, 60, load))
    );
    expect(calls).toBe(1);
    expect(await Promise.all(responses.map((response) => response.text()))).toEqual([
      "value",
      "value",
      "value",
      "value",
      "value"
    ]);
  });
});
