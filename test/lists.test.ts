import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshListSnapshots } from "../src/worker/lists";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      "content-type": "application/json"
    }
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("refreshListSnapshots", () => {
  it("writes top, newest, ask, and show snapshots to R2", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes("topstories.json")) {
        return jsonResponse([1, 2]);
      }
      if (url.includes("newstories.json")) {
        return jsonResponse([3]);
      }
      if (url.includes("askstories.json")) {
        return jsonResponse([4]);
      }
      if (url.includes("showstories.json")) {
        return jsonResponse([5]);
      }
      if (url.includes("/item/1.json")) {
        return jsonResponse({
          id: 1,
          type: "story",
          title: "First",
          by: "pg",
          score: 10,
          descendants: 2
        });
      }
      if (url.includes("/item/2.json")) {
        return jsonResponse({
          id: 2,
          type: "story",
          title: "Second",
          by: "dang",
          score: 5,
          descendants: 1
        });
      }
      if (url.includes("/item/3.json")) {
        return jsonResponse({
          id: 3,
          type: "story",
          title: "Newest",
          by: "sama",
          score: 1,
          descendants: 0
        });
      }
      if (url.includes("/item/4.json")) {
        return jsonResponse({
          id: 4,
          type: "story",
          title: "Ask",
          by: "asker",
          score: 2,
          descendants: 0
        });
      }
      if (url.includes("/item/5.json")) {
        return jsonResponse({
          id: 5,
          type: "story",
          title: "Show",
          by: "maker",
          score: 3,
          descendants: 0
        });
      }

      return new Response("not found", { status: 404 });
    });

    const counts = await refreshListSnapshots(env, 2);
    expect(counts).toEqual({ topstories: 2, newest: 1, askstories: 1, showstories: 1 });

    const top = await env.LISTS.get("lists/topstories.json");
    const newest = await env.LISTS.get("lists/newest.json");
    const ask = await env.LISTS.get("lists/askstories.json");
    const show = await env.LISTS.get("lists/showstories.json");

    await expect(top?.json()).resolves.toMatchObject({
      items: [
        { id: 1, title: "First" },
        { id: 2, title: "Second" }
      ]
    });
    await expect(newest?.json()).resolves.toMatchObject({
      items: [{ id: 3, title: "Newest" }]
    });
    await expect(ask?.json()).resolves.toMatchObject({
      items: [{ id: 4, title: "Ask" }]
    });
    await expect(show?.json()).resolves.toMatchObject({
      items: [{ id: 5, title: "Show" }]
    });
  });

  it("deduplicates item fetches shared by multiple lists", async () => {
    let itemFetches = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes("topstories.json")) {
        return jsonResponse([101]);
      }
      if (url.includes("askstories.json")) {
        return jsonResponse([101]);
      }
      if (url.includes("/item/101.json")) {
        itemFetches += 1;
        return jsonResponse({
          id: 101,
          type: "story",
          title: "Shared",
          by: "pg",
          score: 4,
          descendants: 0
        });
      }

      return new Response("not found", { status: 404 });
    });

    await refreshListSnapshots(env, 2, ["topstories", "askstories"]);

    expect(itemFetches).toBe(1);
    await expect((await env.LISTS.get("lists/topstories.json"))?.json()).resolves.toMatchObject({
      items: [{ id: 101, title: "Shared" }]
    });
    await expect((await env.LISTS.get("lists/askstories.json"))?.json()).resolves.toMatchObject({
      items: [{ id: 101, title: "Shared" }]
    });
  });
});
