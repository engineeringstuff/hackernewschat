import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("waitlist", () => {
  it("stores a normalized email in KV", async () => {
    const response = await SELF.fetch("https://example.com/api/waitlist", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://example.com"
      },
      body: JSON.stringify({ email: "  USER@Example.com " })
    });

    expect(response.status).toBe(200);

    const keys = await env.WAITLIST.list({ prefix: "waitlist:" });
    expect(keys.keys).toHaveLength(1);

    const key = keys.keys[0]?.name;
    expect(key).toBeTruthy();
    const value = await env.WAITLIST.get(key as string);
    expect(JSON.parse(value as string)).toMatchObject({ email: "user@example.com" });
  });

  it("rejects invalid email addresses", async () => {
    const response = await SELF.fetch("https://example.com/api/waitlist", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://example.com"
      },
      body: JSON.stringify({ email: "not-an-email" })
    });

    expect(response.status).toBe(400);
  });

  it("rejects writes without a matching Origin", async () => {
    const response = await SELF.fetch("https://example.com/api/waitlist", {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({ email: "cross@example.com" })
    });

    expect(response.status).toBe(403);
  });

  it("rate limits a burst of waitlist writes", async () => {
    let last: Response | null = null;
    for (let index = 0; index < 11; index += 1) {
      last = await SELF.fetch("https://example.com/api/waitlist", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://example.com",
          "cf-connecting-ip": "203.0.113.77"
        },
        body: JSON.stringify({ email: `burst-${index}@example.com` })
      });
    }

    expect(last?.status).toBe(429);
    expect(last?.headers.get("retry-after")).toBeTruthy();
  });

  it("accepts the no-JS form fallback and renders confirmation", async () => {
    const response = await SELF.fetch("https://example.com/waitlist", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://example.com"
      },
      body: "email=form%40example.com",
      redirect: "manual"
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("on the list.");

    const keys = await env.WAITLIST.list({ prefix: "waitlist:" });
    const values = await Promise.all(keys.keys.map(async (key) => env.WAITLIST.get(key.name)));

    expect(values.some((value) => JSON.parse(value as string).email === "form@example.com")).toBe(
      true
    );
  });
});

it("removes an email through the no-JS form", async () => {
  const joined = await SELF.fetch("https://example.com/waitlist", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://example.com",
      "cf-connecting-ip": "203.0.113.91"
    },
    body: "email=remove-me%40example.com",
    redirect: "manual"
  });
  const cookie = (joined.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  expect(cookie).toContain("waitlist_delete_");

  const response = await SELF.fetch("https://example.com/waitlist/delete", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://example.com",
      "cf-connecting-ip": "203.0.113.92",
      cookie
    },
    body: "email=remove-me%40example.com",
    redirect: "manual"
  });
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toContain("status=removed");

  const keys = await env.WAITLIST.list({ prefix: "waitlist:" });
  const values = await Promise.all(keys.keys.map(async (key) => env.WAITLIST.get(key.name)));
  expect(
    values.some((value) => JSON.parse(value as string).email === "remove-me@example.com")
  ).toBe(false);
});

it("does not mint a new token on rejoin and rejects a wrong token", async () => {
  const first = await SELF.fetch("https://example.com/waitlist", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://example.com",
      "cf-connecting-ip": "203.0.113.95"
    },
    body: "email=rejoin%40example.com",
    redirect: "manual"
  });
  const firstCookie = (first.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

  const second = await SELF.fetch("https://example.com/waitlist", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://example.com",
      "cf-connecting-ip": "203.0.113.96"
    },
    body: "email=rejoin%40example.com",
    redirect: "manual"
  });
  expect(second.headers.get("set-cookie")).toBeNull();

  const wrong = await SELF.fetch("https://example.com/waitlist/delete", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://example.com",
      "cf-connecting-ip": "203.0.113.97",
      cookie: `waitlist_delete_${(await import("../src/worker/waitlist")).waitlistCookieName("rejoin@example.com")}=wrong-token`
    },
    body: "email=rejoin%40example.com",
    redirect: "manual"
  });
  expect(wrong.headers.get("location")).toContain("error=not_removable");

  const removed = await SELF.fetch("https://example.com/waitlist/delete", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://example.com",
      "cf-connecting-ip": "203.0.113.98",
      cookie: firstCookie
    },
    body: "email=rejoin%40example.com",
    redirect: "manual"
  });
  expect(removed.headers.get("location")).toContain("status=removed");
});

it("removes an email with a saved deletion code", async () => {
  const joined = await SELF.fetch("https://example.com/waitlist", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://example.com",
      "cf-connecting-ip": "203.0.113.99"
    },
    body: "email=portable-unit%40example.com",
    redirect: "manual"
  });
  const html = await joined.text();
  const match = html.match(/<code>([a-f0-9]{32})<\/code>/);
  expect(match).not.toBeNull();

  const removed = await SELF.fetch("https://example.com/waitlist/delete", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://example.com",
      "cf-connecting-ip": "203.0.113.100"
    },
    body: `email=portable-unit%40example.com&code=${match?.[1]}`,
    redirect: "manual"
  });
  expect(removed.headers.get("location")).toContain("status=removed");
});
