import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { vapidFingerprint } from "../src/shared/push";
import {
  isTickerIdle,
  markNotificationIdle,
  resetClaimsCache,
  runNotificationTick
} from "../src/ticker/ingest";

function urlOf(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" }
  });
}

function searchResponse(
  hits: unknown[],
  options: { nbHits?: number; page?: number; nbPages?: number } = {}
): Response {
  return json({
    hits,
    nbHits: options.nbHits ?? hits.length,
    page: options.page ?? 0,
    nbPages: options.nbPages ?? (hits.length > 0 ? 1 : 0),
    hitsPerPage: 1000
  });
}

beforeEach(async () => {
  resetClaimsCache();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM notifications"),
    env.DB.prepare("DELETE FROM notify_pending"),
    env.DB.prepare("DELETE FROM notify_dlq"),
    env.DB.prepare("DELETE FROM push_subs"),
    env.DB.prepare("DELETE FROM cap_seen"),
    env.DB.prepare("DELETE FROM purged_claims"),
    env.DB.prepare("DELETE FROM cap_counters"),
    env.DB.prepare("DELETE FROM comment_authors"),
    env.DB.prepare("DELETE FROM claimed_comments"),
    env.DB.prepare("DELETE FROM claimed_stories"),
    env.DB.prepare("DELETE FROM watched_stories"),
    env.DB.prepare("DELETE FROM saved_stories"),
    env.DB.prepare("DELETE FROM watch_pending"),
    env.DB.prepare("DELETE FROM watch_seen"),
    env.DB.prepare("DELETE FROM claims"),
    env.DB.prepare("DELETE FROM cursor")
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("notification ingestion", () => {
  it("reports idle only when there are no notification targets", async () => {
    const now = Math.floor(Date.now() / 1000);

    expect(await isTickerIdle(env)).toBe(true);
    await markNotificationIdle(env, now);
    const cursors = await env.DB.prepare(
      "SELECT name, value FROM cursor WHERE name IN ('notify_last_success', 'notify_tail_at')"
    ).all<{ name: string; value: number }>();
    expect(cursors.results).toHaveLength(2);
    expect(cursors.results?.every((row) => row.value === now)).toBe(true);

    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since, verified_at) VALUES (?, ?, ?, ?)"
    )
      .bind("idle-user", now, now, now)
      .run();
    expect(await isTickerIdle(env)).toBe(false);

    await env.DB.prepare("DELETE FROM claims").run();
    expect(await isTickerIdle(env)).toBe(true);

    await env.DB.prepare(
      `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind("idle-user", 1, "Story", now, now + 3600)
      .run();
    expect(await isTickerIdle(env)).toBe(false);

    await env.DB.prepare("DELETE FROM watched_stories").run();
    await env.DB.prepare(
      `INSERT INTO saved_stories (username, story_id, story_title, created_at)
       VALUES (?, ?, ?, ?)`
    )
      .bind("idle-user", 2, "Saved", now)
      .run();
    expect(await isTickerIdle(env)).toBe(true);

    await env.DB.prepare("DELETE FROM saved_stories").run();
    await env.DB.prepare(
      `INSERT INTO notifications
         (username, comment_id, story_id, parent_id, author, story_title, snippet, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind("idle-user", 1, 1, 1, "author", "Story", "Snippet", now)
      .run();
    expect(await isTickerIdle(env)).toBe(false);
  });

  it("creates a notification for a reply to a claimed comment", async () => {
    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare("INSERT INTO claims (username, created_at, notify_since) VALUES (?, ?, ?)")
      .bind("alice", now, now)
      .run();
    await env.DB.prepare(
      "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (?, ?, ?)"
    )
      .bind(800, "alice", now - 60)
      .run();

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);

      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "900",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          }
        ]);
      }

      if (url.includes("/item/900.json")) {
        return json({
          id: 900,
          type: "comment",
          by: "bob",
          parent: 800,
          time: now,
          text: "<p>Reply text</p>"
        });
      }

      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    const notification = await env.DB.prepare(
      "SELECT username, author, snippet FROM notifications WHERE comment_id = 900"
    ).first<{ username: string; author: string; snippet: string }>();

    expect(notification).toMatchObject({
      username: "alice",
      author: "bob",
      snippet: "Reply text"
    });
  });

  it("batches watched-thread comments into one digest", async () => {
    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since, verified_at) VALUES (?, ?, ?, ?)"
    )
      .bind("watcher", now, now, now)
      .run();
    await env.DB.prepare(
      `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind("watcher", 700, "A story", now - 60, now + 3600)
      .run();

    const requestedUrls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      requestedUrls.push(url);

      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "902",
            parent_id: 700,
            story_id: 700,
            author: "carol",
            created_at_i: now - 5,
            story_title: "A story",
            comment_text: "<p>Newest comment</p>"
          },
          {
            objectID: "901",
            parent_id: 700,
            story_id: 700,
            author: "bob",
            created_at_i: now - 10,
            story_title: "A story",
            comment_text: "<p>First new comment</p>"
          }
        ]);
      }

      if (url.includes("/item/700.json")) {
        return json({
          id: 700,
          type: "story",
          by: "someone",
          time: now - 3600,
          title: "A story"
        });
      }

      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);
    expect(requestedUrls.some((url) => url.includes("comment_text"))).toBe(true);

    const pending = await env.DB.prepare(
      `SELECT comment_count, latest_comment_id, latest_author, latest_snippet,
              last_at, due_at
         FROM watch_pending WHERE username = ?`
    )
      .bind("watcher")
      .first<{
        comment_count: number;
        latest_comment_id: number;
        latest_author: string;
        latest_snippet: string;
        last_at: number;
        due_at: number;
      }>();
    expect(pending).toMatchObject({
      comment_count: 2,
      latest_comment_id: 902,
      latest_author: "carol",
      latest_snippet: "Newest comment",
      last_at: now - 5
    });
    expect(pending?.due_at).toBeGreaterThan(now);

    const before = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE username = ?"
    )
      .bind("watcher")
      .first<{ n: number }>();
    expect(before?.n).toBe(0);

    await env.DB.prepare("UPDATE watch_pending SET due_at = ? WHERE username = ?")
      .bind(now - 1, "watcher")
      .run();
    await env.DB.prepare(
      `INSERT INTO notify_pending
         (comment_id, parent_id, story_id, author, created_at, story_title, kind, attempts, next_attempt_at)
       VALUES (?, ?, ?, ?, ?, ?, 'reply', 0, ?)`
    )
      .bind(902, 700, 700, "carol", now - 5, "A story", now + 3600)
      .run();
    vi.stubGlobal("fetch", async () => searchResponse([]));
    await runNotificationTick(env);

    const deferred = await env.DB.prepare("SELECT due_at FROM watch_pending WHERE username = ?")
      .bind("watcher")
      .first<{ due_at: number }>();
    expect(deferred?.due_at).toBeGreaterThan(now);
    const deferredNotifications = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE username = ?"
    )
      .bind("watcher")
      .first<{ n: number }>();
    expect(deferredNotifications?.n).toBe(0);

    await env.DB.prepare("DELETE FROM notify_pending WHERE comment_id = ?").bind(902).run();
    await env.DB.prepare("UPDATE watch_pending SET due_at = ? WHERE username = ?")
      .bind(now - 1, "watcher")
      .run();
    await runNotificationTick(env);

    const digest = await env.DB.prepare(
      "SELECT kind, comment_id, author, snippet FROM notifications WHERE username = ?"
    )
      .bind("watcher")
      .first<{ kind: string; comment_id: number; author: string; snippet: string }>();
    expect(digest).toMatchObject({ kind: "watch", comment_id: 902, author: "carol" });
    expect(digest?.snippet).toContain("2 new comments in this thread");
    expect(digest?.snippet).toContain("Latest from carol: Newest comment");
  });

  it("does not notify for saved stories", async () => {
    const now = Math.floor(Date.now() / 1000);

    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, verified_at) VALUES (?, ?, ?, ?)"
      ).bind("saver", now, now, now),
      env.DB.prepare(
        `INSERT INTO saved_stories (username, story_id, story_title, created_at)
         VALUES (?, ?, ?, ?)`
      ).bind("saver", 710, "Saved story", now - 60)
    ]);

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "910",
            parent_id: 710,
            story_id: 710,
            author: "carol",
            created_at_i: now,
            story_title: "Saved story",
            comment_text: "<p>Ignored</p>"
          }
        ]);
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    const [pending, notifications, seen] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS n FROM watch_pending WHERE username = ?")
        .bind("saver")
        .first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE username = ?")
        .bind("saver")
        .first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM watch_seen WHERE username = ?")
        .bind("saver")
        .first<{ n: number }>()
    ]);
    expect(pending?.n).toBe(0);
    expect(notifications?.n).toBe(0);
    expect(seen?.n).toBe(0);
  });

  it("does not batch own, muted, or expired watch hits", async () => {
    const now = Math.floor(Date.now() / 1000);

    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, verified_at, prefs_json) VALUES (?, ?, ?, ?, ?)"
      ).bind("watcher", now, now, now, JSON.stringify({ mutes: ["troll"] })),
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, verified_at) VALUES (?, ?, ?, ?)"
      ).bind("bob", now, now, now),
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, verified_at) VALUES (?, ?, ?, ?)"
      ).bind("expired-watcher", now, now, now),
      env.DB.prepare(
        `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`
      ).bind("watcher", 700, "Muted story", now - 60, now + 3600),
      env.DB.prepare(
        `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`
      ).bind("bob", 701, "Own story", now - 60, now + 3600),
      env.DB.prepare(
        `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`
      ).bind("expired-watcher", 703, "Expired story", now - 60, now - 1)
    ]);

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);

      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "801",
            parent_id: 700,
            story_id: 700,
            author: "troll",
            created_at_i: now,
            story_title: "Muted story",
            comment_text: "<p>Muted</p>"
          },
          {
            objectID: "802",
            parent_id: 701,
            story_id: 701,
            author: "bob",
            created_at_i: now,
            story_title: "Own story",
            comment_text: "<p>Own</p>"
          },
          {
            objectID: "803",
            parent_id: 703,
            story_id: 703,
            author: "dave",
            created_at_i: now,
            story_title: "Expired story",
            comment_text: "<p>Expired</p>"
          }
        ]);
      }

      if (url.match(/\/item\/(700|701|703)\.json$/)) {
        return json({
          id: Number(url.match(/\/item\/(\d+)\.json$/)?.[1]),
          type: "story",
          by: "someone",
          time: now - 3600,
          title: "Story"
        });
      }

      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    const pending = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM watch_pending WHERE username IN ('watcher', 'bob', 'expired-watcher')"
    ).first<{ n: number }>();
    expect(pending?.n).toBe(0);
    const seen = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM watch_seen WHERE username IN ('watcher', 'bob', 'expired-watcher')"
    ).first<{ n: number }>();
    expect(seen?.n).toBe(0);
  });

  it("honours the replies preference", async () => {
    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since, prefs_json) VALUES (?, ?, ?, ?)"
    )
      .bind("alice", now, now, JSON.stringify({ replies: false }))
      .run();
    await env.DB.prepare(
      "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (?, ?, ?)"
    )
      .bind(800, "alice", now - 60)
      .run();

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);

      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "901",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          }
        ]);
      }

      if (url.includes("/item/901.json")) {
        return json({
          id: 901,
          type: "comment",
          by: "bob",
          parent: 800,
          time: now,
          text: "<p>Muted by preference</p>"
        });
      }

      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE comment_id = 901"
    ).first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it("does not poison the author cache on a transient parent failure", async () => {
    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare("INSERT INTO claims (username, created_at, notify_since) VALUES (?, ?, ?)")
      .bind("alice", now, now)
      .run();

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);

      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "902",
            parent_id: 801,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          }
        ]);
      }

      if (url.includes("/item/801.json")) {
        return new Response("temporary failure", { status: 503 });
      }

      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    const cache = await env.DB.prepare(
      "SELECT author FROM comment_authors WHERE comment_id = 801"
    ).first<{ author: string }>();
    expect(cache).toBeNull();

    const pending = await env.DB.prepare(
      "SELECT comment_id FROM notify_pending WHERE comment_id = 902"
    ).first<{ comment_id: number }>();
    expect(pending?.comment_id).toBe(902);
  });

  it("retries a pending top-level story reply", async () => {
    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since, prefs_json) VALUES (?, ?, ?, ?)"
    )
      .bind("alice", now, now, JSON.stringify({ storyReplies: true }))
      .run();
    await env.DB.prepare(
      "INSERT INTO claimed_stories (story_id, username, created_at_i) VALUES (?, ?, ?)"
    )
      .bind(700, "alice", now - 60)
      .run();
    await env.DB.prepare(
      `INSERT INTO notify_pending
         (comment_id, parent_id, story_id, author, created_at, story_title, kind, attempts, next_attempt_at)
       VALUES (?, ?, ?, ?, ?, ?, 'story', 0, ?)`
    )
      .bind(903, 700, 700, "bob", now, "A story", now - 1)
      .run();

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);

      if (url.includes("search_by_date")) {
        return searchResponse([]);
      }

      if (url.includes("/item/903.json")) {
        return json({
          id: 903,
          type: "comment",
          by: "bob",
          parent: 700,
          time: now,
          text: "<p>Top-level reply</p>"
        });
      }

      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    const notification = await env.DB.prepare(
      "SELECT username, author, snippet, story_title FROM notifications WHERE comment_id = 903"
    ).first<{
      username: string;
      author: string;
      snippet: string;
      story_title: string | null;
    }>();

    expect(notification).toMatchObject({
      username: "alice",
      author: "bob",
      snippet: "Top-level reply",
      story_title: "A story"
    });

    const pending = await env.DB.prepare(
      "SELECT comment_id FROM notify_pending WHERE comment_id = 903"
    ).first();
    expect(pending).toBeNull();
  });
});

describe("notification ingestion edge cases", () => {
  it("lazily maps a story when a top-level reply arrives", async () => {
    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since, prefs_json) VALUES (?, ?, ?, ?)"
    )
      .bind("alice", now, now, JSON.stringify({ storyReplies: true }))
      .run();

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);

      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "904",
            parent_id: 700,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          }
        ]);
      }

      if (url.includes("/item/700.json")) {
        return json({ id: 700, type: "story", by: "alice", time: now, title: "A story" });
      }

      if (url.includes("/item/904.json")) {
        return json({
          id: 904,
          type: "comment",
          by: "bob",
          parent: 700,
          time: now,
          text: "<p>Top-level reply</p>"
        });
      }

      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    const notification = await env.DB.prepare(
      "SELECT username, snippet FROM notifications WHERE comment_id = 904"
    ).first<{ username: string; snippet: string }>();
    const story = await env.DB.prepare(
      "SELECT username FROM claimed_stories WHERE story_id = 700"
    ).first<{ username: string }>();

    expect(notification).toMatchObject({ username: "alice", snippet: "Top-level reply" });
    expect(story?.username).toBe("alice");
  });

  it("paginates Algolia windows instead of dropping overflow", async () => {
    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare("INSERT INTO claims (username, created_at, notify_since) VALUES (?, ?, ?)")
      .bind("alice", now, now)
      .run();
    await env.DB.prepare(
      "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (?, ?, ?)"
    )
      .bind(800, "alice", now - 60)
      .run();

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);

      if (url.includes("search_by_date")) {
        const page = Number(new URL(url).searchParams.get("page") ?? "0");
        return searchResponse(
          [
            {
              objectID: String(page === 0 ? 910 : 911),
              parent_id: 800,
              story_id: 700,
              author: "bob",
              created_at_i: now,
              story_title: "A story"
            }
          ],
          { nbHits: 2, page, nbPages: 2 }
        );
      }

      if (url.includes("/item/910.json") || url.includes("/item/911.json")) {
        const id = url.includes("/item/910.json") ? 910 : 911;
        return json({
          id,
          type: "comment",
          by: "bob",
          parent: 800,
          time: now,
          text: `<p>Paginated reply ${id}</p>`
        });
      }

      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE comment_id IN (910, 911)"
    ).first<{ n: number }>();
    expect(count?.n).toBe(2);
  });
});

describe("notification ingestion failure paths", () => {
  const now = Math.floor(Date.now() / 1000);

  async function seedClaim(prefs: Record<string, unknown> = {}): Promise<void> {
    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since, prefs_json) VALUES (?, ?, ?, ?)"
    )
      .bind("alice", now, now, JSON.stringify(prefs))
      .run();
    await env.DB.prepare(
      "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (?, ?, ?)"
    )
      .bind(800, "alice", now - 60)
      .run();
  }

  it("suppresses muted authors", async () => {
    await seedClaim({ mutes: ["bob"] });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "930",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          }
        ]);
      }
      if (url.includes("/item/930.json")) {
        return json({
          id: 930,
          type: "comment",
          by: "bob",
          parent: 800,
          time: now,
          text: "<p>Muted reply</p>"
        });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT id FROM notifications WHERE comment_id = 930").first()
    ).toBeNull();
  });

  it("suppresses story and author caps and records the suppression", async () => {
    await seedClaim();
    const day = new Date(now * 1000).toISOString().slice(0, 10);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed)
         VALUES ('alice', 'inbox_story', '700', ?, 20, 0)`
      ).bind(day),
      env.DB.prepare(
        `INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed)
         VALUES ('alice', 'inbox_author', 'bob', ?, 10, 0)`
      ).bind(day)
    ]);

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "931",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          }
        ]);
      }
      if (url.includes("/item/931.json")) {
        return json({
          id: 931,
          type: "comment",
          by: "bob",
          parent: 800,
          time: now,
          text: "<p>Capped reply</p>"
        });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT id FROM notifications WHERE comment_id = 931").first()
    ).toBeNull();
    const suppressed = await env.DB.prepare(
      "SELECT kind, suppressed FROM cap_counters WHERE username = 'alice' AND day = ? ORDER BY kind"
    )
      .bind(day)
      .all<{ kind: string; suppressed: number }>();
    expect(suppressed.results).toHaveLength(2);
    expect(suppressed.results?.every((row) => row.suppressed >= 1)).toBe(true);
  });

  it("skips dead and deleted comments", async () => {
    await seedClaim();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "932",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          },
          {
            objectID: "933",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          }
        ]);
      }
      if (url.includes("/item/932.json")) {
        return json({
          id: 932,
          type: "comment",
          by: "bob",
          parent: 800,
          time: now,
          text: "dead",
          dead: true
        });
      }
      if (url.includes("/item/933.json")) {
        return json({
          id: 933,
          type: "comment",
          by: "bob",
          parent: 800,
          time: now,
          text: "deleted",
          deleted: true
        });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE comment_id IN (932, 933)"
    ).first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it("drops expired pending rows", async () => {
    await seedClaim();
    await env.DB.prepare(
      `INSERT INTO notify_pending
         (comment_id, parent_id, story_id, author, created_at, story_title, kind, attempts, next_attempt_at)
       VALUES (?, ?, ?, ?, ?, ?, 'reply', 0, ?)`
    )
      .bind(934, 800, 700, "bob", now - 3 * 60 * 60, "A story", now - 1)
      .run();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (urlOf(input).includes("search_by_date")) {
        return searchResponse([]);
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT comment_id FROM notify_pending WHERE comment_id = 934").first()
    ).toBeNull();
  });

  it("moves an exhausted pending row to the DLQ", async () => {
    await seedClaim();
    await env.DB.prepare(
      `INSERT INTO notify_pending
         (comment_id, parent_id, story_id, author, created_at, story_title, kind, attempts, next_attempt_at)
       VALUES (?, ?, ?, ?, ?, ?, 'reply', 2, ?)`
    )
      .bind(935, 801, 700, "bob", now, "A story", now - 1)
      .run();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([]);
      }
      if (url.includes("/item/801.json")) {
        return new Response("temporary failure", { status: 503 });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    const dlq = await env.DB.prepare(
      "SELECT comment_id FROM notify_dlq WHERE comment_id = 935"
    ).first<{ comment_id: number }>();
    const pending = await env.DB.prepare(
      "SELECT comment_id FROM notify_pending WHERE comment_id = 935"
    ).first();
    expect(dlq?.comment_id).toBe(935);
    expect(pending).toBeNull();
  });

  it("does not advance the cursor when an Algolia window cannot be fully read", async () => {
    await seedClaim();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        const page = Number(new URL(url).searchParams.get("page") ?? "0");
        return searchResponse(
          [
            {
              objectID: String(940 + page),
              parent_id: 800,
              story_id: 700,
              author: "bob",
              created_at_i: now,
              story_title: "A story"
            }
          ],
          { nbHits: 100_000, page, nbPages: 100 }
        );
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT value FROM cursor WHERE name = 'notify_last_success'").first()
    ).toBeNull();
  });
});

describe("push enqueue", () => {
  it("enqueues signed push messages for verified claims only", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, prefs_json, verified_at) VALUES ('alice', ?, ?, ?, ?)"
      ).bind(now, now, JSON.stringify({ pushSnippets: true }), now),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (?, 'alice', ?)"
      ).bind(800, now - 60),
      env.DB.prepare(
        "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, vapid_fingerprint) VALUES ('alice', 'device', 'https://fcm.googleapis.com/wp/ticker', 'key', 'auth', ?)"
      ).bind(await vapidFingerprint(env)),
      env.DB.prepare(
        "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, vapid_fingerprint) VALUES ('alice', 'old-device', 'https://fcm.googleapis.com/wp/old', 'key', 'auth', 'old')"
      )
    ]);

    const sendBatch = vi.fn().mockResolvedValue(undefined);
    const pushEnv = {
      ...env,
      PUSH_QUEUE: { sendBatch }
    } as unknown as typeof env;

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "936",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          }
        ]);
      }
      if (url.includes("/item/936.json")) {
        return json({
          id: 936,
          type: "comment",
          by: "bob",
          parent: 800,
          time: now,
          text: "<p>Push me</p>"
        });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(pushEnv);

    expect(sendBatch).toHaveBeenCalledTimes(1);
    const messages = sendBatch.mock.calls[0]?.[0] as Array<{ body: Record<string, unknown> }>;
    expect(messages).toHaveLength(1);
    expect(messages[0]?.body).toMatchObject({
      username: "alice",
      title: "New reply from bob on A story",
      body: "Push me",
      tag: "s700"
    });
    expect(String(messages[0]?.body.url)).toContain("ref=push&sub=");
    expect(String(messages[0]?.body.url)).toContain("#comment-936");
  });
});

describe("push fan-out", () => {
  it("limits one notification to ten subscriptions", async () => {
    const now = Math.floor(Date.now() / 1000);
    const fingerprint = await vapidFingerprint(env);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, verified_at) VALUES ('alice', ?, ?, ?)"
      ).bind(now, now, now),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (800, 'alice', ?)"
      ).bind(now - 60),
      ...Array.from({ length: 11 }, (_, index) =>
        env.DB.prepare(
          "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, vapid_fingerprint) VALUES ('alice', 'device', ?, 'key', 'auth', ?)"
        ).bind(`https://fcm.googleapis.com/wp/fanout-${index}`, fingerprint)
      )
    ]);

    const sendBatch = vi.fn().mockResolvedValue(undefined);
    const pushEnv = {
      ...env,
      PUSH_QUEUE: { sendBatch }
    } as unknown as typeof env;

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "937",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          }
        ]);
      }
      if (url.includes("/item/937.json")) {
        return json({
          id: 937,
          type: "comment",
          by: "bob",
          parent: 800,
          time: now,
          text: "<p>Fanout</p>"
        });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(pushEnv);

    const messages = sendBatch.mock.calls[0]?.[0] as Array<unknown>;
    expect(messages).toHaveLength(10);
  });
});

describe("push hourly cap", () => {
  it("records suppression when the hourly cap is exceeded", async () => {
    const now = Math.floor(Date.now() / 1000);
    const fingerprint = await vapidFingerprint(env);
    const hour = new Date(now * 1000).toISOString().slice(0, 13);
    const day = new Date(now * 1000).toISOString().slice(0, 10);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, verified_at) VALUES ('alice', ?, ?, ?)"
      ).bind(now, now, now),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (800, 'alice', ?)"
      ).bind(now - 60),
      env.DB.prepare(
        "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, vapid_fingerprint) VALUES ('alice', 'device', 'https://fcm.googleapis.com/wp/capped', 'key', 'auth', ?)"
      ).bind(fingerprint),
      env.DB.prepare(
        "INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed) VALUES ('alice', 'push_hour', ?, ?, 10, 0)"
      ).bind(hour, day)
    ]);

    const sendBatch = vi.fn().mockResolvedValue(undefined);
    const pushEnv = { ...env, PUSH_QUEUE: { sendBatch } } as unknown as typeof env;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "938",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          }
        ]);
      }
      if (url.includes("/item/938.json")) {
        return json({
          id: 938,
          type: "comment",
          by: "bob",
          parent: 800,
          time: now,
          text: "<p>Capped</p>"
        });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(pushEnv);

    expect(sendBatch).not.toHaveBeenCalled();
    const row = await env.DB.prepare(
      "SELECT suppressed FROM cap_counters WHERE username = 'alice' AND kind = 'push_hour'"
    ).first<{ suppressed: number }>();
    expect(row?.suppressed).toBe(1);
  });
});

describe("cap serialization", () => {
  it("does not exceed a daily story cap within one wave", async () => {
    const now = Math.floor(Date.now() / 1000);
    const day = new Date(now * 1000).toISOString().slice(0, 10);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (800, 'alice', ?)"
      ).bind(now - 60),
      env.DB.prepare(
        "INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed) VALUES ('alice', 'inbox_story', '700', ?, 19, 0)"
      ).bind(day)
    ]);

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "950",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "A story"
          },
          {
            objectID: "951",
            parent_id: 800,
            story_id: 700,
            author: "carol",
            created_at_i: now,
            story_title: "A story"
          }
        ]);
      }
      const match = url.match(/\/item\/(\d+)\.json/);
      if (match) {
        const id = Number(match[1]);
        return json({
          id,
          type: "comment",
          by: id === 950 ? "bob" : "carol",
          parent: 800,
          time: now,
          text: `<p>${id}</p>`
        });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE comment_id IN (950, 951)"
    ).first<{ n: number }>();
    const cap = await env.DB.prepare(
      "SELECT n, suppressed FROM cap_counters WHERE username = 'alice' AND kind = 'inbox_story'"
    ).first<{ n: number; suppressed: number }>();
    expect(count?.n).toBe(1);
    expect(cap?.n).toBe(20);
    expect(cap?.suppressed).toBe(1);
  });
});

describe("tick capacity", () => {
  it("queues overflow hits instead of stalling the cursor", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
    )
      .bind(now, now)
      .run();

    const hits = [9101, 9102, 9103].map((id) => ({
      objectID: String(id),
      parent_id: 800,
      story_id: 700,
      author: "bob",
      created_at_i: now,
      story_title: "A story"
    }));

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse(hits);
      }
      return new Response("not found", { status: 404 });
    });

    const capped = { ...env, TICK_HIT_CAP: "2" } as unknown as typeof env;
    await runNotificationTick(capped);

    const pending = await env.DB.prepare(
      "SELECT comment_id FROM notify_pending WHERE comment_id IN (9101, 9102, 9103) ORDER BY comment_id"
    ).all<{ comment_id: number }>();
    expect(pending.results?.map((row) => row.comment_id)).toEqual([9103]);
  });
});

describe("notification ingestion coverage edges", () => {
  it("marks success without scanning when there are no claims", async () => {
    const now = Math.floor(Date.now() / 1000);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await runNotificationTick(env);

    const row = await env.DB.prepare(
      "SELECT value FROM cursor WHERE name = 'notify_last_success'"
    ).first<{ value: number }>();
    expect(row?.value).toBeGreaterThanOrEqual(now);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not advance the cursor when Algolia fails", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
    )
      .bind(now, now)
      .run();
    vi.stubGlobal("fetch", async () => {
      throw new Error("algolia down");
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT value FROM cursor WHERE name = 'notify_last_success'").first()
    ).toBeNull();
  });

  it("does not advance the cursor when a window is incomplete", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
    )
      .bind(now, now)
      .run();
    let page = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (urlOf(input).includes("search_by_date")) {
        const current = page;
        page += 1;
        return current === 0
          ? searchResponse(
              [
                {
                  objectID: "900",
                  parent_id: 800,
                  story_id: 700,
                  author: "bob",
                  created_at_i: now,
                  story_title: "Story"
                }
              ],
              { nbHits: 10, page: 0 }
            )
          : searchResponse([], { nbHits: 10, page: current });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT value FROM cursor WHERE name = 'notify_last_success'").first()
    ).toBeNull();
  });

  it("does not cache authors that have been purged", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare("INSERT INTO purged_claims (username, purged_at) VALUES ('bob', ?)").bind(now)
    ]);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "900",
            parent_id: 800,
            story_id: 700,
            author: "carol",
            created_at_i: now,
            story_title: "Story"
          }
        ]);
      }
      if (url.includes("/item/800.json")) {
        return json({ id: 800, type: "comment", by: "bob", time: now, text: "hi" });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT author FROM comment_authors WHERE comment_id = 800").first()
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("skips missing parents and parents without an author", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
    )
      .bind(now, now)
      .run();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "900",
            parent_id: 800,
            story_id: 700,
            author: "carol",
            created_at_i: now,
            story_title: "Story"
          },
          {
            objectID: "901",
            parent_id: 801,
            story_id: 700,
            author: "dave",
            created_at_i: now,
            story_title: "Story"
          }
        ]);
      }
      if (url.includes("/item/800.json")) {
        return json(null);
      }
      if (url.includes("/item/801.json")) {
        return json({ id: 801, type: "comment", by: "", time: now, text: "hi" });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("skips a cached parent with an empty author", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO comment_authors (comment_id, author, checked_at) VALUES (800, '', ?)"
      ).bind(now)
    ]);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (urlOf(input).includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "900",
            parent_id: 800,
            story_id: 700,
            author: "carol",
            created_at_i: now,
            story_title: "Story"
          }
        ]);
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("skips comments already recorded in cap_seen", async () => {
    const now = Math.floor(Date.now() / 1000);
    const day = new Date(now * 1000).toISOString().slice(0, 10);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (800, 'alice', ?)"
      ).bind(now - 60),
      env.DB.prepare(
        "INSERT INTO cap_seen (username, comment_id, day) VALUES ('alice', 900, ?)"
      ).bind(day)
    ]);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "900",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "Story"
          }
        ]);
      }
      if (url.includes("/item/900.json")) {
        return json({ id: 900, type: "comment", by: "bob", time: now, text: "hi" });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("skips own comments, old comments, and disabled story replies", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO claims (username, created_at, notify_since, prefs_json)
         VALUES ('alice', ?, ?, '{"replies":true,"storyReplies":false}')`
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (800, 'alice', ?)"
      ).bind(now - 60),
      env.DB.prepare(
        "INSERT INTO claimed_stories (story_id, username, created_at_i) VALUES (700, 'alice', ?)"
      ).bind(now - 60)
    ]);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (urlOf(input).includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "900",
            parent_id: 800,
            story_id: 700,
            author: "alice",
            created_at_i: now,
            story_title: "Story"
          },
          {
            objectID: "901",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now - 120,
            story_title: "Story"
          },
          {
            objectID: "902",
            parent_id: 700,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "Story"
          }
        ]);
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("moves a pending insert to the DLQ when the pending cap is reached", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 10000)
         INSERT INTO notify_pending
           (comment_id, parent_id, story_id, author, created_at, story_title, kind, attempts, next_attempt_at)
         SELECT 100000 + n, 800, 700, 'bulk', ?, 'Story', 'reply', 0, ?
           FROM seq`
      ).bind(now, now + 3600)
    ]);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (urlOf(input).includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "900",
            parent_id: 800,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "Story"
          }
        ]);
      }
      throw new Error("parent unavailable");
    });

    await runNotificationTick(env);

    const dlq = await env.DB.prepare(
      "SELECT payload FROM notify_dlq WHERE comment_id = 900"
    ).first<{ payload: string }>();
    expect(JSON.parse(dlq?.payload ?? "{}")).toMatchObject({ reason: "pending_cap" });
  });

  it("defers pending rows beyond the per-author limit", async () => {
    const now = Math.floor(Date.now() / 1000);
    const pending = Array.from({ length: 60 }, (_, index) =>
      env.DB.prepare(
        `INSERT INTO notify_pending
           (comment_id, parent_id, story_id, author, created_at, story_title, kind, attempts, next_attempt_at)
         VALUES (?, 800, 700, 'bob', ?, 'Story', 'reply', 0, 0)`
      ).bind(200000 + index, now)
    );
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO comment_authors (comment_id, author, checked_at) VALUES (800, 'nobody', ?)"
      ).bind(now),
      ...pending
    ]);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
      urlOf(input).includes("search_by_date")
        ? searchResponse([])
        : new Response("not found", { status: 404 })
    );

    await runNotificationTick(env);

    const rows = await env.DB.prepare(
      "SELECT next_attempt_at FROM notify_pending ORDER BY comment_id"
    ).all<{ next_attempt_at: number }>();
    expect(rows.results).toHaveLength(10);
    expect(rows.results?.every((row) => row.next_attempt_at > now)).toBe(true);
  });
});

describe("notification ingestion watch failure paths", () => {
  function dbThrowingOn(fragment: string): typeof env.DB {
    return new Proxy(env.DB, {
      get(target, property, receiver) {
        if (property === "prepare") {
          return (sql: string) => {
            if (sql.includes(fragment)) {
              throw new Error(`blocked ${fragment}`);
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
  }

  async function seedWatch(now: number): Promise<void> {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, verified_at) VALUES ('watcher', ?, ?, ?)"
      ).bind(now, now, now),
      env.DB.prepare(
        `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
         VALUES ('watcher', 700, 'Story', ?, ?)`
      ).bind(now - 60, now + 3600)
    ]);
  }

  function stubWatchHit(now: number): void {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse([
          {
            objectID: "900",
            parent_id: 700,
            story_id: 700,
            author: "bob",
            created_at_i: now,
            story_title: "Story",
            comment_text: "<p>Watch comment</p>"
          }
        ]);
      }
      if (url.includes("/item/700.json")) {
        return json({ id: 700, type: "story", by: "someone", time: now - 3600, title: "Story" });
      }
      return new Response("not found", { status: 404 });
    });
  }

  it("continues when watch_seen cannot be written", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seedWatch(now);
    stubWatchHit(now);

    await runNotificationTick({ ...env, DB: dbThrowingOn("INSERT INTO watch_seen") } as typeof env);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM watch_pending").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("rolls back watch_seen when watch_pending cannot be written", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seedWatch(now);
    stubWatchHit(now);

    await runNotificationTick({
      ...env,
      DB: dbThrowingOn("INSERT INTO watch_pending")
    } as typeof env);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM watch_seen").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM watch_pending").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("reschedules a watch digest when notification insertion fails", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, verified_at) VALUES ('watcher', ?, ?, ?)"
      ).bind(now, now, now),
      env.DB.prepare(
        `INSERT INTO watched_stories (username, story_id, story_title, created_at, expires_at)
         VALUES ('watcher', 700, 'Story', ?, ?)`
      ).bind(now - 60, now + 3600),
      env.DB.prepare(
        `INSERT INTO watch_pending
           (username, story_id, story_title, comment_count, latest_comment_id, latest_parent_id,
            latest_author, latest_snippet, first_at, last_at, due_at)
         VALUES ('watcher', 700, 'Story', 1, 900, 700, 'bob', 'hi', ?, ?, 0)`
      ).bind(now - 60, now - 60)
    ]);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
      urlOf(input).includes("search_by_date")
        ? searchResponse([])
        : new Response("not found", { status: 404 })
    );

    await runNotificationTick({
      ...env,
      DB: dbThrowingOn("INSERT INTO notifications")
    } as typeof env);

    const pending = await env.DB.prepare(
      "SELECT due_at FROM watch_pending WHERE username = 'watcher' AND story_id = 700"
    ).first<{ due_at: number }>();
    expect(pending?.due_at).toBeGreaterThan(now);
  });
});

describe("notification ingestion resolve/retry paths", () => {
  function hit(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      objectID: "900",
      parent_id: 800,
      story_id: 700,
      author: "bob",
      created_at_i: Math.floor(Date.now() / 1000),
      story_title: "Story",
      ...overrides
    };
  }

  function stubSearch(hits: Array<Record<string, unknown>>, item: (url: string) => Response): void {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("search_by_date")) {
        return searchResponse(hits);
      }
      return item(url);
    });
  }

  async function seedClaim(now: number): Promise<void> {
    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
    )
      .bind(now, now)
      .run();
  }

  it("skips a hit with no parent", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seedClaim(now);
    stubSearch([hit({ parent_id: null })], () => new Response("not found", { status: 404 }));

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("skips a claimed story whose claim no longer exists", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO claimed_stories (story_id, username, created_at_i) VALUES (700, 'ghost', ?)"
      ).bind(now)
    ]);
    stubSearch([hit({ parent_id: 700 })], () => new Response("not found", { status: 404 }));

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("retries when a story lookup fails", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seedClaim(now);
    stubSearch([hit({ parent_id: 700 })], () => {
      throw new Error("story unavailable");
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT comment_id FROM notify_pending WHERE comment_id = 900").first()
    ).not.toBeNull();
  });

  it("skips a dead story", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seedClaim(now);
    stubSearch([hit({ parent_id: 700 })], (url) =>
      url.includes("/item/700.json")
        ? json({ id: 700, type: "story", by: "someone", dead: true })
        : new Response("not found", { status: 404 })
    );

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("skips a claimed comment whose claim no longer exists", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (800, 'ghost', ?)"
      ).bind(now)
    ]);
    stubSearch([hit()], () => new Response("not found", { status: 404 }));

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications").first<{ n: number }>()
    ).toMatchObject({ n: 0 });
  });

  it("uses a cached parent author and creates the notification", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO comment_authors (comment_id, author, checked_at) VALUES (800, 'alice', ?)"
      ).bind(now)
    ]);
    stubSearch([hit()], (url) =>
      url.includes("/item/900.json")
        ? json({ id: 900, type: "comment", by: "bob", time: now, text: "<p>Reply</p>" })
        : new Response("not found", { status: 404 })
    );

    await runNotificationTick(env);

    const notification = await env.DB.prepare(
      "SELECT username, snippet FROM notifications WHERE comment_id = 900"
    ).first<{ username: string; snippet: string }>();
    expect(notification).toMatchObject({ username: "alice", snippet: "Reply" });
    expect(
      await env.DB.prepare("SELECT username FROM claimed_comments WHERE comment_id = 800").first()
    ).toMatchObject({ username: "alice" });
  });

  it("fetches and caches a parent author before creating the notification", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seedClaim(now);
    stubSearch([hit()], (url) => {
      if (url.includes("/item/800.json")) {
        return json({ id: 800, type: "comment", by: "alice", time: now - 60, text: "parent" });
      }
      if (url.includes("/item/900.json")) {
        return json({ id: 900, type: "comment", by: "bob", time: now, text: "<p>Reply</p>" });
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT username FROM claimed_comments WHERE comment_id = 800").first()
    ).toMatchObject({ username: "alice" });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE comment_id = 900").first<{
        n: number;
      }>()
    ).toMatchObject({ n: 1 });
  });

  it("retries when the reply comment fetch fails", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (800, 'alice', ?)"
      ).bind(now - 60)
    ]);
    stubSearch([hit()], (url) => {
      if (url.includes("/item/900.json")) {
        throw new Error("comment unavailable");
      }
      return new Response("not found", { status: 404 });
    });

    await runNotificationTick(env);

    expect(
      await env.DB.prepare("SELECT comment_id FROM notify_pending WHERE comment_id = 900").first()
    ).not.toBeNull();
  });

  it("does not advance the cursor when notification insertion throws", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        "INSERT INTO claimed_comments (comment_id, username, created_at_i) VALUES (800, 'alice', ?)"
      ).bind(now - 60)
    ]);
    stubSearch([hit()], (url) =>
      url.includes("/item/900.json")
        ? json({ id: 900, type: "comment", by: "bob", time: now, text: "<p>Reply</p>" })
        : new Response("not found", { status: 404 })
    );

    const failingDb = new Proxy(env.DB, {
      get(target, property, receiver) {
        if (property === "prepare") {
          return (sql: string) => {
            if (sql.includes("INSERT INTO notifications")) {
              throw new Error("notifications unavailable");
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });

    await runNotificationTick({ ...env, DB: failingDb } as typeof env);

    expect(
      await env.DB.prepare("SELECT value FROM cursor WHERE name = 'notify_last_success'").first()
    ).toBeNull();
  });
});
