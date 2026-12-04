import { createExecutionContext, env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/worker/app";

const origin = "https://example.com";
const username = "topics-follow";

function cookiesFrom(response: Response): { cookie: string; csrf: string } {
  const header = response.headers.get("set-cookie") ?? "";
  const values = header.match(/(?:claim|csrf)=[^;]+/g) ?? [];
  const csrf = values.find((value) => value.startsWith("csrf="))?.slice("csrf=".length) ?? "";

  return {
    cookie: values.join("; "),
    csrf
  };
}

function enabledEnv(maxSubscriptions = 50): typeof env {
  return {
    ...env,
    TOPIC_CLASSIFY_ENABLED: "1",
    TOPIC_MAX_SUBSCRIPTIONS_PER_USER: String(maxSubscriptions)
  } as unknown as typeof env;
}

async function reset(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM topic_subscriptions WHERE username = ?").bind(username),
    env.DB.prepare("DELETE FROM claim_tokens WHERE username = ?").bind(username),
    env.DB.prepare("DELETE FROM claims WHERE username = ?").bind(username)
  ]);
}

async function seed(verified = true): Promise<{ cookie: string; csrf: string }> {
  const response = await SELF.fetch(
    `${origin}/api/dev/seed-session?username=${username}${verified ? "&verified=1" : ""}`,
    { method: "POST" }
  );
  return cookiesFrom(response);
}

async function request(
  path: string,
  method: string,
  customEnv: typeof env = enabledEnv(),
  cookie = "",
  csrf = "",
  body?: unknown
): Promise<Response> {
  const headers: Record<string, string> = { origin };
  if (cookie) {
    headers.cookie = cookie;
  }
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (csrf) {
    headers["x-csrf-token"] = csrf;
  }

  return createApp().fetch(
    new Request(`${origin}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    }),
    customEnv,
    createExecutionContext()
  );
}

beforeEach(reset);
afterEach(reset);

describe("topic follow API", () => {
  it("reports signed-out status without exposing follow state", async () => {
    const response = await request("/api/topics/follow?topic=security", "GET");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vary")?.toLowerCase()).toContain("cookie");
    expect(await response.json()).toMatchObject({
      enabled: true,
      signedIn: false,
      verified: false,
      following: false
    });
  });

  it("follows and unfollows a topic for a verified account", async () => {
    const { cookie, csrf } = await seed();

    const initial = await request("/api/topics/follow?topic=security", "GET", enabledEnv(), cookie);
    expect(await initial.json()).toMatchObject({
      signedIn: true,
      verified: true,
      following: false
    });

    const follow = await request("/api/topics/follow", "POST", enabledEnv(), cookie, csrf, {
      topic: "security",
      follow: true
    });
    expect(follow.status).toBe(200);
    expect(await follow.json()).toMatchObject({ ok: true, following: true });

    const duplicate = await request("/api/topics/follow", "POST", enabledEnv(), cookie, csrf, {
      topic: "security",
      follow: true
    });
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({ ok: true, following: true });

    const following = await request(
      "/api/topics/follow?topic=security",
      "GET",
      enabledEnv(),
      cookie
    );
    expect(await following.json()).toMatchObject({ following: true });

    const unfollow = await request("/api/topics/follow", "POST", enabledEnv(), cookie, csrf, {
      topic: "security",
      follow: false
    });
    expect(unfollow.status).toBe(200);
    expect(await unfollow.json()).toMatchObject({ ok: true, following: false });

    const remaining = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM topic_subscriptions WHERE username = ?"
    )
      .bind(username)
      .first<{ count: number }>();
    expect(remaining?.count).toBe(0);
  });

  it("requires a verified account to follow", async () => {
    const { cookie, csrf } = await seed(false);
    const status = await request("/api/topics/follow?topic=ai", "GET", enabledEnv(), cookie);
    expect(await status.json()).toMatchObject({
      signedIn: true,
      verified: false,
      following: false
    });

    const response = await request("/api/topics/follow", "POST", enabledEnv(), cookie, csrf, {
      topic: "ai",
      follow: true
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "verification_required" });
  });

  it("rejects signed-out and invalid follow requests", async () => {
    const signedOut = await request(
      "/api/topics/follow",
      "POST",
      enabledEnv(),
      "csrf=test-token",
      "test-token",
      { topic: "ai", follow: true }
    );
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toMatchObject({ error: "unauthorized" });

    const { cookie, csrf } = await seed();
    const invalidTopic = await request("/api/topics/follow", "POST", enabledEnv(), cookie, csrf, {
      topic: "not-a-topic",
      follow: true
    });
    expect(invalidTopic.status).toBe(400);

    const invalidBody = await request("/api/topics/follow", "POST", enabledEnv(), cookie, csrf, {
      topic: "ai"
    });
    expect(invalidBody.status).toBe(400);
  });

  it("enforces the per-user subscription cap", async () => {
    const { cookie, csrf } = await seed();
    const customEnv = enabledEnv(2);

    for (const topic of ["ai", "security"]) {
      const response = await request("/api/topics/follow", "POST", customEnv, cookie, csrf, {
        topic,
        follow: true
      });
      expect(response.status).toBe(200);
    }

    const limited = await request("/api/topics/follow", "POST", customEnv, cookie, csrf, {
      topic: "startups",
      follow: true
    });
    expect(limited.status).toBe(409);
    expect(await limited.json()).toMatchObject({ error: "subscription_limit" });
  });

  it("is unavailable when topic classification is disabled", async () => {
    const disabled = env;
    const status = await request("/api/topics/follow?topic=ai", "GET", disabled);
    expect(await status.json()).toMatchObject({ enabled: false });

    const { cookie, csrf } = await seed();
    const response = await request("/api/topics/follow", "POST", disabled, cookie, csrf, {
      topic: "ai",
      follow: true
    });
    expect(response.status).toBe(404);
  });
});
