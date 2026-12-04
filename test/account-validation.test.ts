import { createExecutionContext, env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/worker/app";

const origin = "https://example.com";
const username = "account-validation";
const otherUsername = "account-validation-unverified";

function cookiesFrom(response: Response): { cookie: string; csrf: string } {
  const header = response.headers.get("set-cookie") ?? "";
  const values = header.match(/(?:claim|csrf)=[^;]+/g) ?? [];
  const csrf = values.find((value) => value.startsWith("csrf="))?.slice("csrf=".length) ?? "";
  return { cookie: values.join("; "), csrf };
}

async function seed(verified: boolean, name = username): Promise<{ cookie: string; csrf: string }> {
  const response = await SELF.fetch(
    `${origin}/api/dev/seed-session?username=${name}${verified ? "&verified=1" : ""}`,
    { method: "POST" }
  );
  await env.DB.prepare("DELETE FROM notifications WHERE username = ?").bind(name).run();
  return cookiesFrom(response);
}

async function reset(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM notifications WHERE username IN (?, ?)").bind(
      username,
      otherUsername
    ),
    env.DB.prepare("DELETE FROM watched_stories WHERE username IN (?, ?)").bind(
      username,
      otherUsername
    ),
    env.DB.prepare("DELETE FROM saved_stories WHERE username IN (?, ?)").bind(
      username,
      otherUsername
    ),
    env.DB.prepare("DELETE FROM push_subs WHERE username IN (?, ?)").bind(username, otherUsername),
    env.DB.prepare("DELETE FROM claim_tokens WHERE username IN (?, ?)").bind(
      username,
      otherUsername
    ),
    env.DB.prepare("DELETE FROM claims WHERE username IN (?, ?)").bind(username, otherUsername),
    env.DB.prepare("DELETE FROM rate_events")
  ]);
}

async function request(
  path: string,
  method: string,
  cookie: string,
  csrf: string,
  body?: unknown,
  customEnv: typeof env = env as typeof env,
  headers: Record<string, string> = {}
): Promise<Response> {
  const url = path.startsWith("/api/") ? path : `/api${path}`;
  return createApp().fetch(
    new Request(`${origin}${url}`, {
      method,
      redirect: "manual",
      headers: {
        cookie,
        origin,
        "x-csrf-token": csrf,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    }),
    customEnv,
    createExecutionContext()
  );
}

beforeEach(reset);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("account route validation", () => {
  it("returns 401 for protected routes without a claim", async () => {
    const { csrf } = await seed(true);
    const csrfCookie = `csrf=${csrf}`;
    const protectedRoutes: Array<[string, string, unknown?]> = [
      ["/watch", "POST", {}],
      ["/watch/remove", "POST", {}],
      ["/notifications/read", "POST", {}],
      ["/notifications/dismiss", "POST", {}],
      ["/notifications/restore", "POST", {}],
      ["/prefs", "POST", {}],
      ["/mute", "POST", {}],
      ["/devices/revoke-push", "POST", {}],
      ["/devices/revoke-all", "POST", {}],
      ["/devices/revoke", "POST", {}],
      ["/account/purge", "POST", {}],
      ["/push/subscribe", "POST", {}],
      ["/push/test", "POST", {}],
      ["/push/unsubscribe", "POST", {}]
    ];

    for (const [path, method, body] of protectedRoutes) {
      expect(
        (await request(path, method, csrfCookie, csrf, body)).status,
        `${method} ${path}`
      ).toBe(401);
    }
    expect((await request("/devices", "GET", "", "")).status).toBe(401);
    expect((await request("/account/export", "GET", "", "")).status).toBe(401);
    expect(
      (
        await request("/push/refresh", "POST", "", "", undefined, env as typeof env, {
          "x-push-refresh": "1"
        })
      ).status
    ).toBe(401);
  });

  it("validates watch requests", async () => {
    const { cookie, csrf } = await seed(true);
    expect((await request("/watch/status?storyId=0", "GET", cookie, csrf)).status).toBe(400);

    const unverified = await seed(false, otherUsername);
    expect(
      await (
        await request("/watch/status?storyId=1", "GET", unverified.cookie, unverified.csrf)
      ).json()
    ).toMatchObject({ verified: false, watching: false });
    expect(
      (await request("/watch", "POST", unverified.cookie, unverified.csrf, { storyId: 1 })).status
    ).toBe(403);
    expect((await request("/watch", "POST", cookie, csrf, { storyId: 0 })).status).toBe(400);
    expect((await request("/watch/remove", "POST", cookie, csrf, { storyId: 0 })).status).toBe(400);

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect((await request("/watch", "POST", cookie, csrf, { storyId: 1 })).status).toBe(502);

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ id: 1, type: "story", dead: true }), {
            headers: { "content-type": "application/json" }
          })
      )
    );
    expect((await request("/watch", "POST", cookie, csrf, { storyId: 1 })).status).toBe(404);
  });

  it("handles bulk notification actions and invalid ids", async () => {
    const { cookie, csrf } = await seed(true);
    expect((await request("/notifications/read", "POST", cookie, csrf, { all: true })).status).toBe(
      200
    );
    expect(
      (await request("/notifications/read", "POST", cookie, csrf, { ids: "nope" })).status
    ).toBe(400);
    expect(
      (await request("/notifications/dismiss", "POST", cookie, csrf, { ids: "nope" })).status
    ).toBe(400);
    expect(
      (await request("/notifications/restore", "POST", cookie, csrf, { ids: "nope" })).status
    ).toBe(400);
  });

  it("validates preferences, mutes, and devices", async () => {
    const { cookie, csrf } = await seed(true);
    expect((await request("/prefs", "POST", cookie, csrf, {})).status).toBe(200);
    expect((await request("/devices", "GET", cookie, csrf)).status).toBe(200);
    expect((await request("/mute", "POST", cookie, csrf, { author: "" })).status).toBe(400);
    expect(
      (await request("/mute", "POST", cookie, csrf, { author: "pg", muted: true })).status
    ).toBe(200);
    expect(
      (await request("/mute", "POST", cookie, csrf, { author: "pg", muted: false })).status
    ).toBe(200);
    expect((await request("/devices/revoke-push", "POST", cookie, csrf, {})).status).toBe(400);
    expect(
      (await request("/devices/revoke-push", "POST", cookie, csrf, { deviceId: "missing" })).status
    ).toBe(200);
    expect((await request("/devices/revoke", "POST", cookie, csrf, {})).status).toBe(400);
    expect(
      (await request("/devices/revoke", "POST", cookie, csrf, { deviceId: "missing" })).status
    ).toBe(200);
    expect((await request("/devices/revoke-all", "POST", cookie, csrf, {})).status).toBe(200);
  });

  it("validates push routes", async () => {
    const { cookie, csrf } = await seed(true);
    const unverified = await seed(false, otherUsername);
    const pushDown = { ...env, VAPID_PRIVATE_KEY: "" } as typeof env;

    expect(
      (await request("/push/subscribe", "POST", unverified.cookie, unverified.csrf, {})).status
    ).toBe(403);
    expect((await request("/push/subscribe", "POST", cookie, csrf, {})).status).toBe(400);
    expect((await request("/push/subscribe", "POST", cookie, csrf, {}, pushDown)).status).toBe(503);

    expect(
      (
        await request("/push/refresh", "POST", cookie, csrf, {}, env as typeof env, {
          "x-push-refresh": "0"
        })
      ).status
    ).toBe(403);
    expect(
      (
        await request(
          "/push/refresh",
          "POST",
          unverified.cookie,
          unverified.csrf,
          {},
          env as typeof env,
          {
            "x-push-refresh": "1"
          }
        )
      ).status
    ).toBe(403);
    expect(
      (
        await request("/push/refresh", "POST", cookie, csrf, {}, env as typeof env, {
          "x-push-refresh": "1"
        })
      ).status
    ).toBe(400);
    expect(
      (
        await request("/push/refresh", "POST", cookie, csrf, {}, pushDown, {
          "x-push-refresh": "1"
        })
      ).status
    ).toBe(503);

    expect(
      (await request("/push/test", "POST", unverified.cookie, unverified.csrf, {})).status
    ).toBe(403);
    expect((await request("/push/test", "POST", cookie, csrf, {})).status).toBe(409);
    expect((await request("/push/test", "POST", cookie, csrf, {}, pushDown)).status).toBe(503);
    expect((await request("/push/unsubscribe", "POST", cookie, csrf, {})).status).toBe(400);
  });
});
