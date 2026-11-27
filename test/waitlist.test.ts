import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("waitlist", () => {
  it("stores a normalised email in KV", async () => {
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

  it("accepts the no-JS form fallback and redirects", async () => {
    const response = await SELF.fetch("https://example.com/waitlist", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://example.com"
      },
      body: "email=form%40example.com",
      redirect: "manual"
    });

    expect(response.status).toBe(303);

    const keys = await env.WAITLIST.list({ prefix: "waitlist:" });
    const values = await Promise.all(keys.keys.map(async (key) => env.WAITLIST.get(key.name)));

    expect(values.some((value) => JSON.parse(value as string).email === "form@example.com")).toBe(
      true
    );
  });
});
