import { createExecutionContext, env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/worker/app";

const origin = "https://example.com";
const username = "topic-settings";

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
    env.DB.prepare("DELETE FROM topic_subscriptions WHERE username = ?").bind(username),
    env.DB.prepare("DELETE FROM notifications WHERE username = ?").bind(username),
    env.DB.prepare("DELETE FROM claims WHERE username = ?").bind(username)
  ]);
}

async function seed(verified = true): Promise<{ cookie: string; csrf: string }> {
  const response = await SELF.fetch(
    `${origin}/api/dev/seed-session?username=${username}${verified ? "&verified=1" : ""}`,
    { method: "POST" }
  );
  await env.DB.prepare("DELETE FROM notifications WHERE username = ?").bind(username).run();
  return cookiesFrom(response);
}

function enabledEnv(): typeof env {
  return { ...env, TOPIC_CLASSIFY_ENABLED: "1" } as typeof env;
}

async function postForm(
  customEnv: typeof env,
  cookie: string,
  csrf: string,
  fields: Record<string, string | string[]>
): Promise<Response> {
  const body = new URLSearchParams();
  body.set("csrf", csrf);
  for (const [key, value] of Object.entries(fields)) {
    if (Array.isArray(value)) {
      for (const entry of value) {
        body.append(key, entry);
      }
    } else {
      body.set(key, value);
    }
  }

  return createApp().fetch(
    new Request(`${origin}/settings/topics`, {
      method: "POST",
      redirect: "manual",
      headers: {
        cookie,
        origin,
        "content-type": "application/x-www-form-urlencoded"
      },
      body: body.toString()
    }),
    customEnv,
    createExecutionContext()
  );
}

beforeEach(reset);
afterEach(reset);

describe("topic settings route", () => {
  it("saves selected valid topics and de-duplicates them", async () => {
    const { cookie, csrf } = await seed();
    const response = await postForm(enabledEnv(), cookie, csrf, {
      topic: ["ai", "security", "not-a-topic", "ai"]
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/settings#topic-subscriptions");

    const rows = await env.DB.prepare(
      "SELECT topic_id FROM topic_subscriptions WHERE username = ? ORDER BY topic_id"
    )
      .bind(username)
      .all<{ topic_id: string }>();
    expect(rows.results).toEqual([{ topic_id: "ai" }, { topic_id: "security" }]);
  });

  it("replaces the previous selection", async () => {
    const { cookie, csrf } = await seed();
    await env.DB.prepare(
      "INSERT INTO topic_subscriptions (username, topic_id) VALUES (?, 'linux'), (?, 'web')"
    )
      .bind(username, username)
      .run();

    await postForm(enabledEnv(), cookie, csrf, { topic: "ai" });

    const rows = await env.DB.prepare(
      "SELECT topic_id FROM topic_subscriptions WHERE username = ? ORDER BY topic_id"
    )
      .bind(username)
      .all<{ topic_id: string }>();
    expect(rows.results).toEqual([{ topic_id: "ai" }]);
  });

  it("redirects to settings when topic classification is disabled", async () => {
    const { cookie, csrf } = await seed();
    const response = await postForm(env as typeof env, cookie, csrf, { topic: "ai" });

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/settings");
    expect(
      await env.DB.prepare("SELECT topic_id FROM topic_subscriptions WHERE username = ?")
        .bind(username)
        .first()
    ).toBeNull();
  });

  it("redirects unverified users to claim", async () => {
    const { cookie, csrf } = await seed(false);
    const response = await postForm(enabledEnv(), cookie, csrf, { topic: "ai" });

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/claim");
    expect(
      await env.DB.prepare("SELECT topic_id FROM topic_subscriptions WHERE username = ?")
        .bind(username)
        .first()
    ).toBeNull();
  });

  it("rejects a CSRF mismatch without changing subscriptions", async () => {
    const { cookie } = await seed();
    const response = await postForm(enabledEnv(), cookie, "wrong", { topic: "ai" });

    expect(response.status).toBe(403);
    expect(
      await env.DB.prepare("SELECT topic_id FROM topic_subscriptions WHERE username = ?")
        .bind(username)
        .first()
    ).toBeNull();
  });
});
