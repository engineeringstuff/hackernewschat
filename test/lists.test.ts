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
  it("writes topstories and newest snapshots to R2", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes("topstories.json")) {
        return jsonResponse([1, 2]);
      }
      if (url.includes("newstories.json")) {
        return jsonResponse([3]);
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

      return new Response("not found", { status: 404 });
    });

    const counts = await refreshListSnapshots(env, 2);
    expect(counts).toEqual({ topstories: 2, newest: 1 });

    const top = await env.LISTS.get("lists/topstories.json");
    const newest = await env.LISTS.get("lists/newest.json");

    await expect(top?.json()).resolves.toMatchObject({
      items: [
        { id: 1, title: "First" },
        { id: 2, title: "Second" }
      ]
    });
    await expect(newest?.json()).resolves.toMatchObject({
      items: [{ id: 3, title: "Newest" }]
    });
  });
});
