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
    env.DB.prepare("DELETE FROM saved_stories"),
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
    await expect(status.json()).resolves.toEqual({
      verified: true,
      watching: true,
      saved: false
    });

    await env.DB.prepare(
      `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind("watchapi", 2000, "Expired", now - 100, now - 1)
      .run();
    const expired = await SELF.fetch(`${origin}/api/watch/status?storyId=2000`, {
      headers: { cookie }
    });
    await expect(expired.json()).resolves.toEqual({
      verified: true,
      watching: false,
      saved: false
    });

    await env.DB.prepare(
      `INSERT INTO saved_stories (username, story_id, story_title, created_at)
       VALUES (?, ?, ?, ?)`
    )
      .bind("watchapi", 3000, "Saved", now)
      .run();

    const exported = await SELF.fetch(`${origin}/api/account/export`, {
      headers: { cookie }
    });
    expect(exported.status).toBe(200);
    const exportData = (await exported.json()) as {
      watchedStories: Array<{ story_id: number }>;
      savedStories: Array<{ story_id: number }>;
    };
    expect(exportData.watchedStories.some((watch) => watch.story_id === 1000)).toBe(true);
    expect(exportData.savedStories.some((saved) => saved.story_id === 3000)).toBe(true);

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

    const remainingSaved = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM saved_stories WHERE username = ?"
    )
      .bind("watchapi")
      .first<{ n: number }>();
    expect(remainingSaved?.n).toBe(0);
  });

  it("saves stories separately and enforces caps when converting modes", async () => {
    const seed = await SELF.fetch(`${origin}/api/dev/seed-session?username=saveapi&verified=1`, {
      method: "POST"
    });
    const { cookie, csrf } = cookiesFrom(seed);
    const now = Math.floor(Date.now() / 1000);

    await env.DB.batch(
      Array.from({ length: 10 }, (_, index) =>
        env.DB.prepare(
          `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?)`
        ).bind("saveapi", 1000 + index, "Story", now, now + 3600)
      )
    );

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const match = String(input).match(/\/item\/(\d+)\.json$/);
      return match ? story(Number(match[1])) : new Response("not found", { status: 404 });
    });

    const post = (body: { storyId: number; mode?: string }) =>
      SELF.fetch(`${origin}/api/watch`, {
        method: "POST",
        headers: {
          cookie,
          origin,
          "content-type": "application/json",
          "x-csrf-token": csrf
        },
        body: JSON.stringify(body)
      });

    const saved = await post({ storyId: 3000, mode: "saved" });
    expect(saved.status).toBe(200);
    await expect(saved.json()).resolves.toEqual({
      ok: true,
      watching: false,
      saved: true
    });

    const savedStatus = await SELF.fetch(`${origin}/api/watch/status?storyId=3000`, {
      headers: { cookie }
    });
    await expect(savedStatus.json()).resolves.toEqual({
      verified: true,
      watching: false,
      saved: true
    });

    const watchAtCap = await post({ storyId: 3001 });
    expect(watchAtCap.status).toBe(409);
    await expect(watchAtCap.json()).resolves.toEqual({ error: "watch_limit" });

    const invalidMode = await post({ storyId: 3002, mode: "later" });
    expect(invalidMode.status).toBe(400);
    await expect(invalidMode.json()).resolves.toEqual({ error: "invalid_mode" });

    const convertAtCap = await post({ storyId: 3000, mode: "watch" });
    expect(convertAtCap.status).toBe(409);
    await expect(convertAtCap.json()).resolves.toEqual({ error: "watch_limit" });

    const stillSaved = await SELF.fetch(`${origin}/api/watch/status?storyId=3000`, {
      headers: { cookie }
    });
    await expect(stillSaved.json()).resolves.toEqual({
      verified: true,
      watching: false,
      saved: true
    });

    const exported = await SELF.fetch(`${origin}/api/account/export`, {
      headers: { cookie }
    });
    const exportData = (await exported.json()) as {
      savedStories: Array<{ story_id: number }>;
    };
    expect(exportData.savedStories.some((item) => item.story_id === 3000)).toBe(true);

    await env.DB.prepare("DELETE FROM watched_stories WHERE username = ? AND story_id = ?")
      .bind("saveapi", 1009)
      .run();

    const converted = await post({ storyId: 3000, mode: "watch" });
    expect(converted.status).toBe(200);
    await expect(converted.json()).resolves.toEqual({
      ok: true,
      watching: true,
      saved: false
    });

    const convertedStatus = await SELF.fetch(`${origin}/api/watch/status?storyId=3000`, {
      headers: { cookie }
    });
    await expect(convertedStatus.json()).resolves.toEqual({
      verified: true,
      watching: true,
      saved: false
    });

    const saveWatched = await post({ storyId: 1000, mode: "saved" });
    expect(saveWatched.status).toBe(200);
    await expect(saveWatched.json()).resolves.toEqual({
      ok: true,
      watching: false,
      saved: true
    });

    const watchedStatus = await SELF.fetch(`${origin}/api/watch/status?storyId=1000`, {
      headers: { cookie }
    });
    await expect(watchedStatus.json()).resolves.toEqual({
      verified: true,
      watching: false,
      saved: true
    });
  });

  it("enforces the saved cap and preserves a watch when conversion fails", async () => {
    const seed = await SELF.fetch(`${origin}/api/dev/seed-session?username=savecap&verified=1`, {
      method: "POST"
    });
    const { cookie, csrf } = cookiesFrom(seed);
    const now = Math.floor(Date.now() / 1000);

    await env.DB.batch(
      Array.from({ length: 200 }, (_, index) =>
        env.DB.prepare(
          `INSERT INTO saved_stories (username, story_id, story_title, created_at)
           VALUES (?, ?, ?, ?)`
        ).bind("savecap", 4000 + index, "Saved", now)
      )
    );
    await env.DB.prepare(
      `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind("savecap", 5000, "Watched", now, now + 3600)
      .run();

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const match = String(input).match(/\/item\/(\d+)\.json$/);
      return match ? story(Number(match[1])) : new Response("not found", { status: 404 });
    });

    const post = (body: { storyId: number; mode?: string }) =>
      SELF.fetch(`${origin}/api/watch`, {
        method: "POST",
        headers: {
          cookie,
          origin,
          "content-type": "application/json",
          "x-csrf-token": csrf
        },
        body: JSON.stringify(body)
      });

    const overCap = await post({ storyId: 5001, mode: "saved" });
    expect(overCap.status).toBe(409);
    await expect(overCap.json()).resolves.toEqual({ error: "saved_limit" });

    const convertAtCap = await post({ storyId: 5000, mode: "saved" });
    expect(convertAtCap.status).toBe(409);
    await expect(convertAtCap.json()).resolves.toEqual({ error: "saved_limit" });

    const watchPreserved = await SELF.fetch(`${origin}/api/watch/status?storyId=5000`, {
      headers: { cookie }
    });
    await expect(watchPreserved.json()).resolves.toEqual({
      verified: true,
      watching: true,
      saved: false
    });

    await env.DB.prepare("DELETE FROM saved_stories WHERE username = ? AND story_id = ?")
      .bind("savecap", 4000)
      .run();

    const saved = await post({ storyId: 5001, mode: "saved" });
    expect(saved.status).toBe(200);
    await expect(saved.json()).resolves.toEqual({
      ok: true,
      watching: false,
      saved: true
    });
  });

  it("removes watches and saved stories through the toggle endpoint", async () => {
    const seed = await SELF.fetch(`${origin}/api/dev/seed-session?username=removeapi&verified=1`, {
      method: "POST"
    });
    const { cookie, csrf } = cookiesFrom(seed);
    const now = Math.floor(Date.now() / 1000);

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const match = String(input).match(/\/item\/(\d+)\.json$/);
      return match ? story(Number(match[1])) : new Response("not found", { status: 404 });
    });

    const post = (path: string, body: { storyId: number; mode?: string }) =>
      SELF.fetch(`${origin}${path}`, {
        method: "POST",
        headers: {
          cookie,
          origin,
          "content-type": "application/json",
          "x-csrf-token": csrf
        },
        body: JSON.stringify(body)
      });

    const saved = await post("/api/watch", { storyId: 6000, mode: "saved" });
    expect(saved.status).toBe(200);
    const removedSaved = await post("/api/watch/remove", { storyId: 6000 });
    expect(removedSaved.status).toBe(200);
    await expect(removedSaved.json()).resolves.toEqual({
      ok: true,
      watching: false,
      saved: false
    });
    const remainingSaved = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM saved_stories WHERE username = ?"
    )
      .bind("removeapi")
      .first<{ n: number }>();
    expect(remainingSaved?.n).toBe(0);

    const watched = await post("/api/watch", { storyId: 6001 });
    expect(watched.status).toBe(200);
    await env.DB.prepare(
      `INSERT INTO watch_pending
         (username, story_id, story_title, comment_count, latest_comment_id, latest_parent_id,
          latest_author, latest_snippet, first_at, last_at, due_at)
       VALUES (?, ?, ?, 1, ?, 1, 'author', 'snippet', ?, ?, ?)`
    )
      .bind("removeapi", 6001, "Story", 10, now - 60, now - 60, now - 60)
      .run();

    const removedWatch = await post("/api/watch/remove", { storyId: 6001 });
    expect(removedWatch.status).toBe(200);
    await expect(removedWatch.json()).resolves.toEqual({
      ok: true,
      watching: false,
      saved: false
    });

    const [remainingWatches, remainingPending] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS n FROM watched_stories WHERE username = ?")
        .bind("removeapi")
        .first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM watch_pending WHERE username = ?")
        .bind("removeapi")
        .first<{ n: number }>()
    ]);
    expect(remainingWatches?.n).toBe(0);
    expect(remainingPending?.n).toBe(0);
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
