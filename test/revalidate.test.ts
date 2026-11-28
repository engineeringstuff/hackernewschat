import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revalidateDeletedNotifications } from "../src/ticker/revalidate";

function urlOf(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM notifications"),
    env.DB.prepare("DELETE FROM claims")
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("notification deletion revalidation", () => {
  it("leaves a notification unchecked when the upstream check fails", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO notifications (username, comment_id, author, created_at) VALUES ('alice', 4243, 'bob', ?)"
    )
      .bind(now - 10_000)
      .run();

    vi.stubGlobal("fetch", async () => {
      throw new Error("network unavailable");
    });

    await revalidateDeletedNotifications(env);

    const row = await env.DB.prepare(
      "SELECT deleted_at, checked_at FROM notifications WHERE comment_id = 4243"
    ).first<{ deleted_at: number | null; checked_at: number | null }>();

    expect(row?.deleted_at).toBeNull();
    expect(row?.checked_at).toBeNull();
  });

  it("soft-deletes a notification whose comment is gone", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO notifications (username, comment_id, author, created_at) VALUES ('alice', 4242, 'bob', ?)"
    )
      .bind(now - 10_000)
      .run();

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes("/item/4242.json")) {
        return new Response("null", {
          headers: { "content-type": "application/json" }
        });
      }
      return new Response("not found", { status: 404 });
    });

    await revalidateDeletedNotifications(env);

    const row = await env.DB.prepare(
      "SELECT deleted_at, checked_at FROM notifications WHERE comment_id = 4242"
    ).first<{ deleted_at: number | null; checked_at: number | null }>();

    expect(row?.deleted_at).toBeTypeOf("number");
    expect(row?.checked_at).toBeTypeOf("number");
  });
});
