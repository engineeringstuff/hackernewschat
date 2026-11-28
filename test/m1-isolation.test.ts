import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const origin = "https://example.com";

function urlOf(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" }
  });
}

function installHnMock(): void {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = urlOf(input);

    if (url.includes("/user/alice.json")) {
      return json({ id: "alice", created: 1, karma: 1, about: "", submitted: [] });
    }
    if (url.includes("/user/bob.json")) {
      return json({ id: "bob", created: 1, karma: 1, about: "", submitted: [] });
    }

    return new Response("not found", { status: 404 });
  });
}

function cookiesFrom(response: Response): { cookie: string; csrf: string } {
  const header = response.headers.get("set-cookie") ?? "";
  const values = header.match(/(?:claim|csrf)=[^;]+/g) ?? [];
  const csrf = values.find((value) => value.startsWith("csrf="))?.slice("csrf=".length) ?? "";

  return {
    cookie: values.join("; "),
    csrf
  };
}

async function claim(username: string): Promise<{ cookie: string; csrf: string }> {
  const response = await SELF.fetch(`${origin}/api/claim`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ username })
  });

  expect(response.status).toBe(200);
  return cookiesFrom(response);
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM notifications"),
    env.DB.prepare("DELETE FROM claim_tokens"),
    env.DB.prepare("DELETE FROM claim_proofs"),
    env.DB.prepare("DELETE FROM pair_codes"),
    env.DB.prepare("DELETE FROM claimed_comments"),
    env.DB.prepare("DELETE FROM claimed_stories"),
    env.DB.prepare("DELETE FROM claims")
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("M1 isolation and negative paths", () => {
  it("scopes inbox, export, and purge to the current user", async () => {
    installHnMock();
    const alice = await claim("alice");
    const bob = await claim("bob");

    const aliceNotification = await env.DB.prepare(
      `INSERT INTO notifications
         (username, comment_id, story_id, parent_id, author, story_title, snippet, created_at)
       VALUES ('alice', 1001, 1, 1, 'bob', 'Story', 'For alice', 1)
       RETURNING id`
    ).run<{ id: number }>();
    const bobNotification = await env.DB.prepare(
      `INSERT INTO notifications
         (username, comment_id, story_id, parent_id, author, story_title, snippet, created_at)
       VALUES ('bob', 1002, 1, 1, 'alice', 'Story', 'For bob', 2)
       RETURNING id`
    ).run<{ id: number }>();

    const aliceId = aliceNotification.results?.[0]?.id;
    const bobId = bobNotification.results?.[0]?.id;
    expect(aliceId).toBeTypeOf("number");
    expect(bobId).toBeTypeOf("number");

    const readBobAsAlice = await SELF.fetch(`${origin}/api/notifications/read`, {
      method: "POST",
      headers: {
        origin,
        cookie: alice.cookie,
        "content-type": "application/json",
        "x-csrf-token": alice.csrf
      },
      body: JSON.stringify({ ids: [bobId] })
    });
    expect(readBobAsAlice.status).toBe(200);

    const bobRow = await env.DB.prepare("SELECT read_at FROM notifications WHERE id = ?")
      .bind(bobId)
      .first<{ read_at: number | null }>();
    expect(bobRow?.read_at).toBeNull();

    const aliceInbox = await SELF.fetch(`${origin}/notifications`, {
      headers: { cookie: alice.cookie }
    });
    expect(aliceInbox.headers.get("cache-control")).toBe("no-store");
    const aliceHtml = await aliceInbox.text();
    expect(aliceHtml).toContain("For alice");
    expect(aliceHtml).not.toContain("For bob");

    const exportResponse = await SELF.fetch(`${origin}/api/account/export`, {
      headers: { cookie: alice.cookie }
    });
    expect(exportResponse.status).toBe(200);
    expect(exportResponse.headers.get("cache-control")).toBe("no-store");
    const exported = (await exportResponse.json()) as {
      claim: { username: string };
      notifications: Array<{ snippet: string }>;
    };
    expect(exported.claim.username).toBe("alice");
    expect(exported.notifications.map((row) => row.snippet)).toEqual(["For alice"]);

    const purge = await SELF.fetch(`${origin}/api/account/purge`, {
      method: "POST",
      headers: {
        origin,
        cookie: alice.cookie,
        "content-type": "application/json",
        "x-csrf-token": alice.csrf
      },
      body: "{}"
    });
    expect(purge.status).toBe(200);

    const aliceClaim = await env.DB.prepare(
      "SELECT username FROM claims WHERE username = 'alice'"
    ).first();
    const bobClaim = await env.DB.prepare(
      "SELECT username FROM claims WHERE username = 'bob'"
    ).first();
    expect(aliceClaim).toBeNull();
    expect(bobClaim).not.toBeNull();

    const bobStillReadable = await SELF.fetch(`${origin}/api/unread`, {
      headers: { cookie: bob.cookie }
    });
    expect(bobStillReadable.status).toBe(200);
    await expect(bobStillReadable.json()).resolves.toEqual({ unread: 1 });

    for (const table of [
      "notifications",
      "notify_dlq",
      "cap_seen",
      "cap_counters",
      "claim_proofs",
      "claim_recoveries",
      "pair_codes",
      "push_subs",
      "claimed_comments",
      "claimed_stories",
      "claim_tokens"
    ]) {
      const row = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM ${table} WHERE username = 'alice'`
      ).first<{ n: number }>();
      expect(row?.n, table).toBe(0);
    }
  });

  it("rejects unknown users, bad verification tokens, pairing codes, and CSRF", async () => {
    installHnMock();
    const alice = await claim("alice");

    const unknown = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "nobody" })
    });
    expect(unknown.status).toBe(404);

    const badVerification = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: alice.cookie,
        "content-type": "application/json",
        "x-csrf-token": alice.csrf
      },
      body: JSON.stringify({ token: "not-a-proof" })
    });
    expect(badVerification.status).toBe(400);

    const badPair = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", code: "000000", pairId: "wrong" })
    });
    expect(badPair.status).toBe(401);

    const noCsrf = await SELF.fetch(`${origin}/api/notifications/read`, {
      method: "POST",
      headers: {
        origin,
        cookie: alice.cookie,
        "content-type": "application/json"
      },
      body: JSON.stringify({ ids: [1] })
    });
    expect(noCsrf.status).toBe(403);
  });
});
