import { createExecutionContext, env, SELF } from "cloudflare:test";
import { createApp } from "../src/worker/app";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const origin = "https://example.com";
const username = "topic-routes";
const otherUsername = "topic-routes-other";

function cookiesFrom(response: Response): { cookie: string; csrf: string } {
  const header = response.headers.get("set-cookie") ?? "";
  const values = header.match(/(?:claim|csrf)=[^;]+/g) ?? [];
  const csrf = values.find((value) => value.startsWith("csrf="))?.slice("csrf=".length) ?? "";

  return {
    cookie: values.join("; "),
    csrf
  };
}

async function reset(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM topic_digest_items WHERE username IN (?, ?)").bind(
      username,
      otherUsername
    ),
    env.DB.prepare("DELETE FROM topic_digests WHERE username IN (?, ?)").bind(
      username,
      otherUsername
    ),
    env.DB.prepare("DELETE FROM notifications WHERE username IN (?, ?)").bind(
      username,
      otherUsername
    ),
    env.DB.prepare("DELETE FROM topic_subscriptions WHERE username IN (?, ?)").bind(
      username,
      otherUsername
    ),
    env.DB.prepare("DELETE FROM claims WHERE username IN (?, ?)").bind(username, otherUsername)
  ]);
}

async function seed(usernameToSeed: string): Promise<{ cookie: string; csrf: string }> {
  const response = await SELF.fetch(
    `${origin}/api/dev/seed-session?username=${usernameToSeed}&verified=1`,
    { method: "POST" }
  );
  await env.DB.prepare("DELETE FROM notifications WHERE username = ?").bind(usernameToSeed).run();
  return cookiesFrom(response);
}

async function insertDigest(
  usernameToSeed: string,
  windowStart: number,
  storyId: number,
  title: string
): Promise<number> {
  const digest = await env.DB.prepare(
    `INSERT INTO topic_digests (username, window_start, story_count, created_at)
     VALUES (?, ?, 1, ?) RETURNING id`
  )
    .bind(usernameToSeed, windowStart, windowStart)
    .first<{ id: number }>();
  await env.DB.prepare(
    `INSERT INTO topic_digest_items
       (digest_id, username, story_id, topic_id, topic_label, score,
        story_title, story_url, story_author, rank)
     VALUES (?, ?, ?, 'ai', 'AI', 0.9, ?, NULL, 'pg', 0)`
  )
    .bind(digest?.id, usernameToSeed, storyId, title)
    .run();
  return digest?.id ?? 0;
}

function postForm(
  path: string,
  cookie: string,
  csrf: string,
  fields: Record<string, string>
): Promise<Response> {
  return SELF.fetch(`${origin}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      cookie,
      origin,
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({ csrf, ...fields }).toString()
  });
}

function enabledEnv(): typeof env {
  return { ...env, TOPIC_CLASSIFY_ENABLED: "1" } as typeof env;
}

async function fetchEnabledPage(path: string, cookie: string): Promise<Response> {
  return createApp().fetch(
    new Request(`${origin}${path}`, { headers: { cookie } }),
    enabledEnv(),
    createExecutionContext()
  );
}

function dbFailingOn(fragment: string): typeof env.DB {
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

async function fetchWithEnv(
  path: string,
  customEnv: typeof env,
  cookie: string
): Promise<Response> {
  return createApp().fetch(
    new Request(`${origin}${path}`, { headers: { cookie } }),
    customEnv,
    createExecutionContext()
  );
}

beforeEach(reset);
afterEach(reset);

describe("topics inbox routes", () => {
  it("lists digests and applies read, dismiss, restore, and delete", async () => {
    const { cookie, csrf } = await seed(username);
    const digestId = await insertDigest(username, 1, 1001, "AI story");

    const page = await fetchEnabledPage("/notifications?filter=topics", cookie);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("AI story");
    expect(html).toContain(`data-topic-digest-id="${digestId}"`);

    expect(
      (
        await postForm("/notifications/topics", cookie, csrf, {
          id: String(digestId),
          action: "read"
        })
      ).status
    ).toBe(303);
    expect(
      await env.DB.prepare("SELECT read_at FROM topic_digests WHERE id = ?")
        .bind(digestId)
        .first<{ read_at: number | null }>()
    ).toMatchObject({ read_at: expect.any(Number) });

    expect(
      (
        await postForm("/notifications/topics", cookie, csrf, {
          id: String(digestId),
          action: "dismiss"
        })
      ).status
    ).toBe(303);
    expect(
      await env.DB.prepare("SELECT dismissed_at FROM topic_digests WHERE id = ?")
        .bind(digestId)
        .first<{ dismissed_at: number | null }>()
    ).toMatchObject({ dismissed_at: expect.any(Number) });

    expect(
      (
        await postForm("/notifications/topics", cookie, csrf, {
          id: String(digestId),
          action: "restore"
        })
      ).status
    ).toBe(303);
    expect(
      await env.DB.prepare("SELECT dismissed_at FROM topic_digests WHERE id = ?")
        .bind(digestId)
        .first<{ dismissed_at: number | null }>()
    ).toMatchObject({ dismissed_at: null });

    expect(
      (
        await postForm("/notifications/topics", cookie, csrf, {
          id: String(digestId),
          action: "delete"
        })
      ).status
    ).toBe(303);
    expect(
      await env.DB.prepare("SELECT deleted_at FROM topic_digests WHERE id = ?")
        .bind(digestId)
        .first<{ deleted_at: number | null }>()
    ).toMatchObject({ deleted_at: expect.any(Number) });

    const afterDelete = await fetchEnabledPage("/notifications?filter=topics", cookie);
    expect(await afterDelete.text()).not.toContain("AI story");
  });

  it("does not mutate another user's digest", async () => {
    const { cookie, csrf } = await seed(username);
    await seed(otherUsername);
    const otherDigestId = await insertDigest(otherUsername, 2, 1002, "Other story");

    const response = await postForm("/notifications/topics", cookie, csrf, {
      id: String(otherDigestId),
      action: "dismiss"
    });
    expect(response.status).toBe(303);

    expect(
      await env.DB.prepare("SELECT dismissed_at FROM topic_digests WHERE id = ?")
        .bind(otherDigestId)
        .first<{ dismissed_at: number | null }>()
    ).toMatchObject({ dismissed_at: null });
  });

  it("marks all topic digests read", async () => {
    const { cookie, csrf } = await seed(username);
    const first = await insertDigest(username, 3, 1003, "First");
    const second = await insertDigest(username, 4, 1004, "Second");

    const response = await postForm("/notifications/read-all", cookie, csrf, {});
    expect(response.status).toBe(303);

    const rows = await env.DB.prepare(
      "SELECT id, read_at FROM topic_digests WHERE username = ? ORDER BY id"
    )
      .bind(username)
      .all<{ id: number; read_at: number | null }>();
    expect(rows.results).toHaveLength(2);
    expect(rows.results?.map((row) => row.id)).toEqual([first, second]);
    expect(rows.results?.every((row) => row.read_at !== null)).toBe(true);
  });

  it("dismisses all of the current user's topic digests only", async () => {
    const { cookie, csrf } = await seed(username);
    await seed(otherUsername);
    const first = await insertDigest(username, 5, 1005, "Mine");
    const otherDigestId = await insertDigest(otherUsername, 6, 1006, "Theirs");

    const response = await postForm("/notifications/topics/dismiss-all", cookie, csrf, {});
    expect(response.status).toBe(303);

    expect(
      await env.DB.prepare("SELECT dismissed_at FROM topic_digests WHERE id = ?")
        .bind(first)
        .first<{ dismissed_at: number | null }>()
    ).toMatchObject({ dismissed_at: expect.any(Number) });
    expect(
      await env.DB.prepare("SELECT dismissed_at FROM topic_digests WHERE id = ?")
        .bind(otherDigestId)
        .first<{ dismissed_at: number | null }>()
    ).toMatchObject({ dismissed_at: null });
  });

  it("unsubscribes from a topic from the digest", async () => {
    const { cookie, csrf } = await seed(username);
    await insertDigest(username, 8, 1008, "AI story");
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO topic_subscriptions (username, topic_id) VALUES (?, 'ai'), (?, 'security')"
      ).bind(username, username)
    ]);

    const response = await postForm("/notifications/topics/unsubscribe", cookie, csrf, {
      topic: "ai"
    });
    expect(response.status).toBe(303);

    const rows = await env.DB.prepare(
      "SELECT topic_id FROM topic_subscriptions WHERE username = ? ORDER BY topic_id"
    )
      .bind(username)
      .all<{ topic_id: string }>();
    expect(rows.results).toEqual([{ topic_id: "security" }]);
  });

  it("redirects the topics filter when topics are disabled", async () => {
    const { cookie } = await seed(username);
    const response = await SELF.fetch(`${origin}/notifications?filter=topics`, {
      headers: { cookie },
      redirect: "manual"
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/notifications");
  });

  it("does not query topic tables on settings or the main inbox when disabled", async () => {
    const { cookie } = await seed(username);

    const settings = await fetchWithEnv(
      "/settings",
      { ...env, TOPIC_CLASSIFY_ENABLED: "0", DB: dbFailingOn("FROM topic_subscriptions") },
      cookie
    );
    expect(settings.status).toBe(200);

    const inbox = await fetchWithEnv(
      "/notifications",
      { ...env, TOPIC_CLASSIFY_ENABLED: "0", DB: dbFailingOn("FROM topic_digests") },
      cookie
    );
    expect(inbox.status).toBe(200);
  });

  it("rejects a CSRF token mismatch without changing the digest", async () => {
    const { cookie } = await seed(username);
    const digestId = await insertDigest(username, 7, 1007, "AI story");

    const response = await postForm("/notifications/topics", cookie, "wrong", {
      id: String(digestId),
      action: "read"
    });
    expect(response.status).toBe(403);

    expect(
      await env.DB.prepare("SELECT read_at FROM topic_digests WHERE id = ?")
        .bind(digestId)
        .first<{ read_at: number | null }>()
    ).toMatchObject({ read_at: null });
  });
});
