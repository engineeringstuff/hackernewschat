import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const origin = "https://example.com";

function cookiesFrom(response: Response): { cookie: string; csrf: string } {
  const header = response.headers.get("set-cookie") ?? "";
  const values = header.match(/(?:claim|csrf)=[^;]+/g) ?? [];
  const csrf = values.find((value) => value.startsWith("csrf="))?.slice("csrf=".length) ?? "";

  return {
    cookie: values.join("; "),
    csrf
  };
}

function story(id: number): Response {
  return new Response(JSON.stringify({ id, type: "story", by: "pg", time: 1, title: "Story" }), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

beforeEach(async () => {
  vi.unstubAllGlobals();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM watched_stories"),
    env.DB.prepare("DELETE FROM watch_pending"),
    env.DB.prepare("DELETE FROM watch_seen"),
    env.DB.prepare("DELETE FROM notifications"),
    env.DB.prepare("DELETE FROM claims")
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("watch API", () => {
  it("enforces the cap and allows refreshing an existing watch", async () => {
    const seed = await SELF.fetch(`${origin}/api/dev/seed-session?username=watchapi&verified=1`, {
      method: "POST"
    });
    const { cookie, csrf } = cookiesFrom(seed);
    const now = Math.floor(Date.now() / 1000);

    await env.DB.batch(
      Array.from({ length: 10 }, (_, index) =>
        env.DB.prepare(
          `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?)`
        ).bind("watchapi", 1000 + index, "Story", now, now + 3600)
      )
    );

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const match = String(input).match(/\/item\/(\d+)\.json$/);
      return match ? story(Number(match[1])) : new Response("not found", { status: 404 });
    });

    const post = (storyId: number) =>
      SELF.fetch(`${origin}/api/watch`, {
        method: "POST",
        headers: {
          cookie,
          origin,
          "content-type": "application/json",
          "x-csrf-token": csrf
        },
        body: JSON.stringify({ storyId })
      });

    const limited = await post(9999);
    expect(limited.status).toBe(409);
    await expect(limited.json()).resolves.toEqual({ error: "watch_limit" });

    const refreshed = await post(1000);
    expect(refreshed.status).toBe(200);

    const status = await SELF.fetch(`${origin}/api/watch/status?storyId=1000`, {
      headers: { cookie }
    });
    await expect(status.json()).resolves.toEqual({ verified: true, watching: true });

    await env.DB.prepare(
      `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind("watchapi", 2000, "Expired", now - 100, now - 1)
      .run();
    const expired = await SELF.fetch(`${origin}/api/watch/status?storyId=2000`, {
      headers: { cookie }
    });
    await expect(expired.json()).resolves.toEqual({ verified: true, watching: false });

    const exported = await SELF.fetch(`${origin}/api/account/export`, {
      headers: { cookie }
    });
    expect(exported.status).toBe(200);
    const exportData = (await exported.json()) as {
      watchedStories: Array<{ story_id: number }>;
    };
    expect(exportData.watchedStories.some((watch) => watch.story_id === 1000)).toBe(true);

    const purge = await SELF.fetch(`${origin}/api/account/purge`, {
      method: "POST",
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: "{}"
    });
    expect(purge.status).toBe(200);
    const remainingWatches = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM watched_stories WHERE username = ?"
    )
      .bind("watchapi")
      .first<{ n: number }>();
    expect(remainingWatches?.n).toBe(0);
  });

  it("rejects watch writes from unverified users", async () => {
    const seed = await SELF.fetch(`${origin}/api/dev/seed-session?username=watchunverified`, {
      method: "POST"
    });
    const { cookie, csrf } = cookiesFrom(seed);

    const response = await SELF.fetch(`${origin}/api/watch`, {
      method: "POST",
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: JSON.stringify({ storyId: 1 })
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "verification_required" });
  });
});
