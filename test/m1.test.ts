import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backfillClaim } from "../src/worker/claims";
import { prune } from "../src/worker/prune";
import { resetRateLimits } from "../src/worker/rate-limit";
import { vapidFingerprint } from "../src/shared/push";

const TEST_P256DH =
  "BNnGfcajj19zV0NaaUh0pPUJfM8AWsZWbluHgeleobiOdO0KUiKT4JbDd_4zAq_7Q6R0r17mZJnlCw01w5r3gNw";
const TEST_AUTH = "r5x_P7WsKVia5oO5irSRbg";

const origin = "https://example.com";
let about = "";

function urlOf(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function installHnMock(): void {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = urlOf(input);

    if (url.includes("/user/alice.json")) {
      return json({ id: "alice", created: 1, karma: 1, about, submitted: [101, 102] });
    }
    if (url.includes("/user/bob.json")) {
      return json({ id: "bob", created: 1, karma: 1, about, submitted: [] });
    }
    if (url.includes("/item/101.json")) {
      return json({
        id: 101,
        type: "comment",
        by: "alice",
        parent: 99,
        time: 1,
        text: "<p>Hello</p>"
      });
    }
    if (url.includes("/item/102.json")) {
      return json({ id: 102, type: "story", by: "alice", time: 2, title: "A story" });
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

beforeEach(async () => {
  resetRateLimits();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM notifications"),
    env.DB.prepare("DELETE FROM claim_tokens"),
    env.DB.prepare("DELETE FROM claim_proofs"),
    env.DB.prepare("DELETE FROM claim_recoveries"),
    env.DB.prepare("DELETE FROM pair_codes"),
    env.DB.prepare("DELETE FROM claimed_comments"),
    env.DB.prepare("DELETE FROM claimed_stories"),
    env.DB.prepare("DELETE FROM rate_events"),
    env.DB.prepare("DELETE FROM push_subs"),
    env.DB.prepare("DELETE FROM claims")
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("M1 claims and inbox", () => {
  it("claims a username, verifies it, and reads the inbox", async () => {
    about = "";
    installHnMock();

    const signedOut = await SELF.fetch(`${origin}/api/session`);
    expect(signedOut.status).toBe(200);
    await expect(signedOut.json()).resolves.toEqual({ user: null, unread: 0 });

    const claim = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json"
      },
      body: JSON.stringify({ username: "alice" })
    });

    expect(claim.status).toBe(200);
    const data = (await claim.json()) as {
      username: string;
      verification: { token: string; text: string; secret: string };
    };
    expect(data.username).toBe("alice");
    expect(data.verification.text).toContain("hackandchat-verify-");

    const { cookie, csrf } = cookiesFrom(claim);
    expect(cookie).toContain("claim=");
    expect(csrf).not.toBe("");

    const unverifiedSession = await SELF.fetch(`${origin}/api/session`, {
      headers: { cookie }
    });
    await expect(unverifiedSession.json()).resolves.toEqual({
      user: { username: "alice", verified: false },
      unread: 0
    });

    const claimRow = await env.DB.prepare("SELECT username FROM claims WHERE username = ?")
      .bind("alice")
      .first<{ username: string }>();
    expect(claimRow?.username).toBe("alice");

    const claimedComments = await env.DB.prepare(
      "SELECT comment_id FROM claimed_comments WHERE username = ?"
    )
      .bind("alice")
      .all<{ comment_id: number }>();
    expect(claimedComments.results?.map((row) => row.comment_id)).toContain(101);

    about = `Profile ${data.verification.text}`;
    const verify = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: JSON.stringify({ token: data.verification.token })
    });
    expect(verify.status).toBe(200);

    const verifiedSession = await SELF.fetch(`${origin}/api/session`, {
      headers: { cookie }
    });
    await expect(verifiedSession.json()).resolves.toEqual({
      user: { username: "alice", verified: true },
      unread: 0
    });

    const verified = await env.DB.prepare("SELECT verified_at FROM claims WHERE username = ?")
      .bind("alice")
      .first<{ verified_at: number | null }>();
    expect(verified?.verified_at).toBeTypeOf("number");

    await env.DB.prepare(
      `INSERT INTO notifications
         (username, comment_id, story_id, parent_id, author, story_title, snippet, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind("alice", 201, 102, 101, "bob", "A story", "A reply", 10)
      .run();

    const inbox = await SELF.fetch(`${origin}/notifications`, {
      headers: { cookie }
    });
    expect(inbox.status).toBe(200);
    const inboxHtml = await inbox.text();
    expect(inboxHtml).toContain("A reply");
    expect(inboxHtml).toContain("bob");

    const unread = await SELF.fetch(`${origin}/api/unread`, {
      headers: { cookie }
    });
    await expect(unread.json()).resolves.toEqual({ unread: 1 });

    const sessionWithUnread = await SELF.fetch(`${origin}/api/session`, {
      headers: { cookie }
    });
    await expect(sessionWithUnread.json()).resolves.toEqual({
      user: { username: "alice", verified: true },
      unread: 1
    });

    const read = await SELF.fetch(`${origin}/api/notifications/read`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: JSON.stringify({ ids: [1] })
    });
    expect(read.status).toBe(200);

    const unreadAfter = await SELF.fetch(`${origin}/api/unread`, {
      headers: { cookie }
    });
    await expect(unreadAfter.json()).resolves.toEqual({ unread: 0 });

    const prefs = await SELF.fetch(`${origin}/api/prefs`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: JSON.stringify({
        mutes: ["bob", "bad author", "x".repeat(40), "bob"]
      })
    });
    const prefsData = (await prefs.json()) as { prefs: { mutes: string[] } };
    expect(prefsData.prefs.mutes).toEqual(["bob"]);

    const extra = Array.from({ length: 31 }, (_, index) =>
      env.DB.prepare(
        `INSERT INTO notifications
           (username, comment_id, story_id, parent_id, author, story_title, snippet, created_at)
         VALUES ('alice', ?, 102, 101, 'bob', 'A story', 'Extra reply', ?)`
      ).bind(3000 + index, 20 + index)
    );
    await env.DB.batch(extra);

    const firstPage = await SELF.fetch(`${origin}/notifications?filter=all`, {
      headers: { cookie }
    });
    const firstPageHtml = await firstPage.text();
    expect(firstPageHtml).toContain("Older");
    const beforeMatch = firstPageHtml.match(/before=(\d+)/);
    expect(beforeMatch).toBeTruthy();

    const olderPage = await SELF.fetch(
      `${origin}/notifications?filter=all&before=${beforeMatch?.[1]}`,
      { headers: { cookie } }
    );
    expect(olderPage.status).toBe(200);

    const purge = await SELF.fetch(`${origin}/api/account/purge`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: "{}"
    });
    expect(purge.status).toBe(200);

    const remaining = await env.DB.prepare("SELECT username FROM claims WHERE username = ?")
      .bind("alice")
      .first();
    expect(remaining).toBeNull();
  });

  it("reports pending until the HN profile publishes the verification text", async () => {
    about = "";
    installHnMock();

    const claim = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json"
      },
      body: JSON.stringify({ username: "bob" })
    });
    expect(claim.status).toBe(200);
    const data = (await claim.json()) as {
      verification: { token: string; text: string };
    };
    expect(data.verification.text).toContain("hackandchat-verify-");

    const { cookie, csrf } = cookiesFrom(claim);

    const pending = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: JSON.stringify({ token: data.verification.token })
    });
    expect(pending.status).toBe(409);
    await expect(pending.json()).resolves.toMatchObject({ error: "verification_pending" });

    about = data.verification.text;
    const verified = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: JSON.stringify({ token: data.verification.token })
    });
    expect(verified.status).toBe(200);
  });

  it("recovers an unverified claim with a profile proof", async () => {
    about = "";
    installHnMock();

    const claim = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const oldSession = cookiesFrom(claim);

    const start = await SELF.fetch(`${origin}/api/recover/start`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    expect(start.status).toBe(200);
    const startData = (await start.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = startData.verification.text;

    const recovered = await SELF.fetch(`${origin}/api/recover/check`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        token: startData.verification.token,
        secret: startData.verification.secret
      })
    });
    expect(recovered.status).toBe(200);
    const newSession = cookiesFrom(recovered);
    expect(newSession.cookie).toContain("claim=");

    const oldCookie = await SELF.fetch(`${origin}/api/unread`, {
      headers: { cookie: oldSession.cookie }
    });
    expect(oldCookie.status).toBe(401);

    const newCookie = await SELF.fetch(`${origin}/api/unread`, {
      headers: { cookie: newSession.cookie }
    });
    expect(newCookie.status).toBe(200);
  });

  it("schedules and executes verified-claim recovery after the cooldown", async () => {
    about = "";
    installHnMock();
    const claimResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const first = cookiesFrom(claimResponse);
    const claimData = (await claimResponse.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = claimData.verification.text;

    const verified = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: first.cookie,
        "content-type": "application/json",
        "x-csrf-token": first.csrf
      },
      body: JSON.stringify({ token: claimData.verification.token })
    });
    expect(verified.status).toBe(200);

    const start = await SELF.fetch(`${origin}/api/recover/start`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const startData = (await start.json()) as {
      verification: { token: string; text: string; secret: string; expiresAt: number };
    };
    about = startData.verification.text;

    const scheduled = await SELF.fetch(`${origin}/api/recover/check`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        token: startData.verification.token,
        secret: startData.verification.secret
      })
    });
    expect(scheduled.status).toBe(202);
    const scheduledData = (await scheduled.json()) as { executeAfter: number };
    expect(startData.verification.expiresAt).toBeGreaterThan(scheduledData.executeAfter);

    const pendingStart = await SELF.fetch(`${origin}/api/recover/start`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    expect(pendingStart.status).toBe(409);

    const recovery = await env.DB.prepare(
      "SELECT proof_hash FROM claim_recoveries WHERE username = 'alice'"
    ).first<{ proof_hash: string }>();
    const alert = await env.DB.prepare(
      "SELECT kind FROM security_alerts WHERE username = 'alice' AND kind = 'recovery_requested'"
    ).first<{ kind: string }>();
    expect(recovery?.proof_hash).toBeTypeOf("string");
    expect(alert?.kind).toBe("recovery_requested");

    await env.DB.prepare("UPDATE claim_recoveries SET execute_after = ? WHERE username = 'alice'")
      .bind(Math.floor(Date.now() / 1000) - 1)
      .run();

    const executed = await SELF.fetch(`${origin}/api/recover/check`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        token: startData.verification.token,
        secret: startData.verification.secret
      })
    });
    expect(executed.status).toBe(200);
    const newSession = cookiesFrom(executed);

    const oldCookie = await SELF.fetch(`${origin}/api/unread`, {
      headers: { cookie: first.cookie }
    });
    expect(oldCookie.status).toBe(401);

    const newCookie = await SELF.fetch(`${origin}/api/unread`, {
      headers: { cookie: newSession.cookie }
    });
    expect(newCookie.status).toBe(200);
  });

  it("does not accept a verification proof as a recovery credential", async () => {
    about = "";
    installHnMock();
    const claimResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const session = cookiesFrom(claimResponse);
    const claimData = (await claimResponse.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = claimData.verification.text;

    const theft = await SELF.fetch(`${origin}/api/recover/check`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        token: claimData.verification.token
      })
    });
    expect(theft.status).toBe(401);

    const verify = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ token: claimData.verification.token })
    });
    expect(verify.status).toBe(200);
  });

  it("keeps a recovered old unverified claim through prune", async () => {
    about = "";
    installHnMock();
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since, last_seen_at) VALUES ('alice', ?, ?, ?)"
      ).bind(now - 40 * 86_400, now - 40 * 86_400, now - 40 * 86_400),
      env.DB.prepare(
        "INSERT INTO claim_tokens (token_hash, username, device_id, created_at, last_seen_at) VALUES ('old-token', 'alice', 'old-device', ?, ?)"
      ).bind(now - 40 * 86_400, now - 40 * 86_400)
    ]);

    await env.DB.prepare(
      "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth) VALUES ('alice', 'old-device', 'https://fcm.googleapis.com/wp/recover', ?, ?)"
    )
      .bind(TEST_P256DH, TEST_AUTH)
      .run();

    const start = await SELF.fetch(`${origin}/api/recover/start`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const startData = (await start.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = startData.verification.text;

    const recovered = await SELF.fetch(`${origin}/api/recover/check`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        token: startData.verification.token,
        secret: startData.verification.secret
      })
    });
    expect(recovered.status).toBe(200);
    const session = cookiesFrom(recovered);

    await prune(env, now + 60);

    const claim = await env.DB.prepare(
      "SELECT username FROM claims WHERE username = 'alice'"
    ).first<{ username: string }>();
    const token = await env.DB.prepare(
      "SELECT token_hash FROM claim_tokens WHERE username = 'alice'"
    ).first<{ token_hash: string }>();
    const push = await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'alice'").first();
    expect(claim?.username).toBe("alice");
    expect(session.cookie).toContain("claim=");
    expect(token?.token_hash).toBeTypeOf("string");
    expect(push).toBeNull();
  });

  it("rejects a recovery proof after it expires", async () => {
    about = "";
    installHnMock();
    const claimResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const first = cookiesFrom(claimResponse);
    const claimData = (await claimResponse.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = claimData.verification.text;
    await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: first.cookie,
        "content-type": "application/json",
        "x-csrf-token": first.csrf
      },
      body: JSON.stringify({ token: claimData.verification.token })
    });

    const start = await SELF.fetch(`${origin}/api/recover/start`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const startData = (await start.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = startData.verification.text;
    await env.DB.prepare(
      "UPDATE claim_proofs SET expires_at = ? WHERE username = 'alice' AND purpose = 'recover'"
    )
      .bind(Math.floor(Date.now() / 1000) - 1)
      .run();

    const expired = await SELF.fetch(`${origin}/api/recover/check`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        token: startData.verification.token,
        secret: startData.verification.secret
      })
    });
    expect(expired.status).toBe(401);
  });

  it("requires the correct recovery client secret", async () => {
    about = "";
    installHnMock();
    await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const start = await SELF.fetch(`${origin}/api/recover/start`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const startData = (await start.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = startData.verification.text;

    const missing = await SELF.fetch(`${origin}/api/recover/check`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", token: startData.verification.token })
    });
    expect(missing.status).toBe(401);

    const wrong = await SELF.fetch(`${origin}/api/recover/check`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        token: startData.verification.token,
        secret: "wrong-secret"
      })
    });
    expect(wrong.status).toBe(401);

    const correct = await SELF.fetch(`${origin}/api/recover/check`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        token: startData.verification.token,
        secret: startData.verification.secret
      })
    });
    expect(correct.status).toBe(200);
  });

  it("binds verification proofs to the issuing device", async () => {
    about = "";
    installHnMock();
    const claimResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const first = cookiesFrom(claimResponse);
    const claimData = (await claimResponse.json()) as {
      verification: { token: string; text: string; secret: string };
    };

    const mint = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: {
        origin,
        cookie: first.cookie,
        "content-type": "application/json",
        "x-csrf-token": first.csrf
      },
      body: JSON.stringify({ action: "mint" })
    });
    const mintData = (await mint.json()) as { code: string; pairId: string };
    const secondResponse = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        code: mintData.code,
        pairId: mintData.pairId
      })
    });
    const second = cookiesFrom(secondResponse);

    about = claimData.verification.text;

    const wrongDevice = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: second.cookie,
        "content-type": "application/json",
        "x-csrf-token": second.csrf
      },
      body: JSON.stringify({ token: claimData.verification.token })
    });
    expect(wrongDevice.status).toBe(400);

    const rightDevice = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: first.cookie,
        "content-type": "application/json",
        "x-csrf-token": first.csrf
      },
      body: JSON.stringify({ token: claimData.verification.token })
    });
    expect(rightDevice.status).toBe(200);
  });

  it("exports and purges username-keyed rate events and comment-author cache", async () => {
    about = "";
    installHnMock();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM topic_digest_items WHERE username = 'alice'"),
      env.DB.prepare("DELETE FROM topic_digests WHERE username = 'alice'"),
      env.DB.prepare("DELETE FROM topic_notified WHERE username = 'alice'"),
      env.DB.prepare("DELETE FROM topic_pending WHERE username = 'alice'"),
      env.DB.prepare("DELETE FROM topic_subscriptions WHERE username = 'alice'"),
      env.DB.prepare("DELETE FROM topic_dlq WHERE username = 'alice'"),
      env.DB.prepare("DELETE FROM topic_dlq WHERE story_id = 45")
    ]);
    const claim = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const { cookie, csrf } = cookiesFrom(claim);

    await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: JSON.stringify({ action: "mint" })
    });
    await env.DB.prepare(
      "INSERT INTO comment_authors (comment_id, author, checked_at) VALUES (123, 'alice', ?)"
    )
      .bind(Math.floor(Date.now() / 1000))
      .run();
    const pushRow = await env.DB.prepare(
      "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth) VALUES ('alice', 'device', 'https://fcm.googleapis.com/wp/export', ?, ?) RETURNING id"
    )
      .bind(TEST_P256DH, TEST_AUTH)
      .run<{ id: number }>();
    const pushId = pushRow.results?.[0]?.id as number;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO push_dlq (subscription_id, username, notification_id, comment_id, payload, reason, created_at) VALUES (?, 'alice', 1, 2, '{}', 'not_found', ?)"
      ).bind(pushId, Math.floor(Date.now() / 1000)),
      env.DB.prepare(
        "INSERT INTO push_clicks (sig_hash, subscription_id, used_at) VALUES ('export-click', ?, ?)"
      ).bind(pushId, Math.floor(Date.now() / 1000))
    ]);

    const topicDigest = await env.DB.prepare(
      "INSERT INTO topic_digests (username, window_start, story_count, created_at) VALUES ('alice', 0, 1, ?) RETURNING id"
    )
      .bind(Math.floor(Date.now() / 1000))
      .run<{ id: number }>();
    const topicDigestId = topicDigest.results?.[0]?.id as number;
    await env.DB.batch([
      env.DB.prepare("INSERT INTO topic_subscriptions (username, topic_id) VALUES ('alice', 'ai')"),
      env.DB.prepare(
        "INSERT INTO topic_pending (username, story_id, topic_id, score, enqueued_at) VALUES ('alice', 42, 'ai', 0.9, ?)"
      ).bind(Math.floor(Date.now() / 1000)),
      env.DB.prepare(
        "INSERT INTO topic_notified (username, story_id, notified_at) VALUES ('alice', 41, ?)"
      ).bind(Math.floor(Date.now() / 1000)),
      env.DB.prepare(
        `INSERT INTO topic_digest_items
           (digest_id, username, story_id, topic_id, topic_label, score, rank)
         VALUES (?, 'alice', 43, 'ai', 'AI', 0.9, 0)`
      ).bind(topicDigestId),
      env.DB.prepare(
        "INSERT INTO topic_dlq (story_id, topic_id, username, payload, attempts, created_at) VALUES (44, 'ai', 'alice', '{}', 1, ?)"
      ).bind(Math.floor(Date.now() / 1000)),
      env.DB.prepare(
        "INSERT INTO topic_dlq (story_id, topic_id, username, payload, attempts, created_at) VALUES (45, 'ai', NULL, '{}', 1, ?)"
      ).bind(Math.floor(Date.now() / 1000)),
      env.DB.prepare("INSERT INTO topic_flush_due (username, due_at) VALUES ('alice', ?)").bind(
        Math.floor(Date.now() / 1000)
      )
    ]);

    const exported = await SELF.fetch(`${origin}/api/account/export`, {
      headers: { cookie }
    });
    expect(exported.status).toBe(200);
    const data = (await exported.json()) as {
      rateEvents: Array<{ key: string; n: number }>;
      commentAuthors: Array<{ author: string }>;
      pushSubs: Array<{ endpoint: string }>;
      pushDlq: Array<{ reason: string }>;
      pushClicks: Array<{ sig_hash: string }>;
      topicSubscriptions: Array<{ topic_id: string }>;
      topicPending: Array<{ story_id: number }>;
      topicNotified: Array<{ story_id: number }>;
      topicDigests: Array<{ id: number }>;
      topicDigestItems: Array<{ story_id: number }>;
      topicFlushDue: Array<{ username: string; due_at: number }>;
      topicDlq: Array<{ story_id: number }>;
      truncated: Record<string, boolean>;
      topicExportLimit: number;
    };
    expect(data.rateEvents).toContainEqual(
      expect.objectContaining({ key: "pair:user:alice", n: 1 })
    );
    expect(data.commentAuthors.some((row) => row.author === "alice")).toBe(true);
    expect(
      data.pushSubs.some((row) => row.endpoint === "https://fcm.googleapis.com/wp/export")
    ).toBe(true);
    expect(data.pushDlq.some((row) => row.reason === "not_found")).toBe(true);
    expect(data.pushClicks.some((row) => row.sig_hash === "export-click")).toBe(true);
    expect(data.topicSubscriptions.some((row) => row.topic_id === "ai")).toBe(true);
    expect(data.topicPending.some((row) => row.story_id === 42)).toBe(true);
    expect(data.topicNotified.some((row) => row.story_id === 41)).toBe(true);
    expect(data.topicDigests.some((row) => row.id === topicDigestId)).toBe(true);
    expect(data.topicDigestItems.some((row) => row.story_id === 43)).toBe(true);
    expect(data.topicFlushDue.some((row) => row.username === "alice")).toBe(true);
    expect(data.topicDlq.some((row) => row.story_id === 44)).toBe(true);
    expect(data.topicDlq.some((row) => row.story_id === 45)).toBe(false);
    expect(data.topicExportLimit).toBe(1000);
    expect(data.truncated).toEqual({
      topicSubscriptions: false,
      topicPending: false,
      topicNotified: false,
      topicDigests: false,
      topicDigestItems: false,
      topicFlushDue: false,
      topicDlq: false
    });

    await env.DB.batch(
      Array.from({ length: 1000 }, (_, index) =>
        env.DB.prepare(
          "INSERT OR IGNORE INTO topic_subscriptions (username, topic_id, created_at) VALUES ('alice', ?, 1)"
        ).bind(`bulk-${index}`)
      )
    );
    await env.DB.prepare(
      "INSERT OR IGNORE INTO topic_subscriptions (username, topic_id, created_at) VALUES ('alice', 'bulk-1000', 1)"
    ).run();

    const capped = await SELF.fetch(`${origin}/api/account/export`, {
      headers: { cookie }
    });
    expect(capped.status).toBe(200);
    const cappedData = (await capped.json()) as {
      topicSubscriptions: Array<{ topic_id: string }>;
      truncated: Record<string, boolean>;
    };
    expect(cappedData.topicSubscriptions).toHaveLength(1000);
    expect(cappedData.truncated.topicSubscriptions).toBe(true);

    const purge = await SELF.fetch(`${origin}/api/account/purge`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: "{}"
    });
    expect(purge.status).toBe(200);

    const rateEvent = await env.DB.prepare(
      "SELECT n FROM rate_events WHERE key = 'pair:user:alice'"
    ).first();
    const author = await env.DB.prepare(
      "SELECT comment_id FROM comment_authors WHERE author = 'alice'"
    ).first();
    const push = await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'alice'").first();
    const pushDlq = await env.DB.prepare(
      "SELECT id FROM push_dlq WHERE username = 'alice'"
    ).first();
    const pushClick = await env.DB.prepare(
      "SELECT sig_hash FROM push_clicks WHERE sig_hash = 'export-click'"
    ).first();
    const topicSubscription = await env.DB.prepare(
      "SELECT topic_id FROM topic_subscriptions WHERE username = 'alice'"
    ).first();
    const topicPending = await env.DB.prepare(
      "SELECT story_id FROM topic_pending WHERE username = 'alice'"
    ).first();
    const topicDigestRow = await env.DB.prepare(
      "SELECT id FROM topic_digests WHERE username = 'alice'"
    ).first();
    const topicItem = await env.DB.prepare(
      "SELECT story_id FROM topic_digest_items WHERE username = 'alice'"
    ).first();
    const topicFlushDueRow = await env.DB.prepare(
      "SELECT username FROM topic_flush_due WHERE username = 'alice'"
    ).first();
    const topicDlqRow = await env.DB.prepare(
      "SELECT story_id FROM topic_dlq WHERE username = 'alice'"
    ).first();
    expect(rateEvent).toBeNull();
    expect(author).toBeNull();
    expect(push).toBeNull();
    expect(pushDlq).toBeNull();
    expect(pushClick).toBeNull();
    expect(topicSubscription).toBeNull();
    expect(topicPending).toBeNull();
    expect(topicDigestRow).toBeNull();
    expect(topicItem).toBeNull();
    expect(topicFlushDueRow).toBeNull();
    expect(topicDlqRow).toBeNull();
    expect(
      await env.DB.prepare("SELECT story_id FROM topic_dlq WHERE story_id = 45").first()
    ).not.toBeNull();
  });

  it("mints a missing CSRF cookie for a valid session and protects backfill data", async () => {
    about = "";
    installHnMock();
    const claim = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const session = cookiesFrom(claim);
    const cookieWithoutCsrf = session.cookie
      .split("; ")
      .filter((value) => !value.startsWith("csrf="))
      .join("; ");

    const page = await SELF.fetch(`${origin}/notifications`, {
      headers: { cookie: cookieWithoutCsrf }
    });
    expect(page.status).toBe(200);
    const refreshed = cookiesFrom(page);
    expect(refreshed.csrf).not.toBe("");
    const html = await page.text();
    expect(html).toContain(`name="csrf" value="${refreshed.csrf}"`);

    const backfill = await SELF.fetch(`${origin}/api/claim/backfill`, {
      headers: { cookie: cookieWithoutCsrf }
    });
    expect(backfill.status).toBe(200);
    expect(backfill.headers.get("cache-control")).toBe("no-store");

    const read = await SELF.fetch(`${origin}/api/notifications/read`, {
      method: "POST",
      headers: {
        origin,
        cookie: `${cookieWithoutCsrf}; csrf=${refreshed.csrf}`,
        "content-type": "application/json",
        "x-csrf-token": refreshed.csrf
      },
      body: JSON.stringify({ ids: [] })
    });
    expect(read.status).toBe(400);
  });

  it("logs out the current device without removing the claim", async () => {
    about = "";
    installHnMock();
    const claimResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const { cookie, csrf } = cookiesFrom(claimResponse);
    const device = await env.DB.prepare(
      "SELECT device_id FROM claim_tokens WHERE username = 'alice'"
    ).first<{ device_id: string }>();
    await env.DB.prepare(
      "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth) VALUES ('alice', ?, 'https://fcm.googleapis.com/wp/logout', ?, ?)"
    )
      .bind(device?.device_id, TEST_P256DH, TEST_AUTH)
      .run();

    const logout = await SELF.fetch(`${origin}/logout`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ csrf }).toString(),
      redirect: "manual"
    });
    expect(logout.status).toBe(303);

    const oldSession = await SELF.fetch(`${origin}/api/unread`, {
      headers: { cookie }
    });
    expect(oldSession.status).toBe(401);

    const claim = await env.DB.prepare(
      "SELECT username FROM claims WHERE username = 'alice'"
    ).first();
    const push = await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'alice'").first();
    expect(claim).not.toBeNull();
    expect(push).toBeNull();
  });

  it("does not consume recovery quotas for an unknown username", async () => {
    about = "";
    installHnMock();
    const claim = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    expect(claim.status).toBe(200);

    const missing = await SELF.fetch(`${origin}/api/recover/start`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "unknown-user" })
    });
    expect(missing.status).toBe(404);

    const userCount = await env.DB.prepare(
      "SELECT n FROM rate_events WHERE key = 'recover:user:unknown-user'"
    ).first();
    expect(userCount).toBeNull();
  });

  it("does not consume pairing quotas for an invalid code", async () => {
    about = "";
    installHnMock();
    const claim = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const { cookie, csrf } = cookiesFrom(claim);

    await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: JSON.stringify({ action: "mint" })
    });

    const invalid = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        code: "000000",
        pairId: "not-the-pair-id"
      })
    });
    expect(invalid.status).toBe(401);

    const userCount = await env.DB.prepare(
      "SELECT n FROM rate_events WHERE key = 'pair:user:alice'"
    ).first<{ n: number }>();
    const globalCount = await env.DB.prepare(
      "SELECT n FROM rate_events WHERE key = 'pair:global'"
    ).first<{ n: number }>();

    expect(userCount?.n).toBe(1);
    expect(globalCount).toBeNull();
  });

  it("mints and redeems a pairing code", async () => {
    about = "";
    installHnMock();

    const claim = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const { cookie, csrf } = cookiesFrom(claim);

    const mint = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": csrf
      },
      body: JSON.stringify({ action: "mint" })
    });
    const mintData = (await mint.json()) as { code: string; pairId: string };
    expect(mintData.code).toMatch(/^\d{6}$/);
    expect(mintData.pairId).toBeTypeOf("string");

    const wrongPairId = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        code: mintData.code,
        pairId: "wrong-pair-id"
      })
    });
    expect(wrongPairId.status).toBe(401);

    const redeem = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        code: mintData.code,
        pairId: mintData.pairId
      })
    });
    expect(redeem.status).toBe(200);
    expect(cookiesFrom(redeem).cookie).toContain("claim=");
  });
  it("expires pairing codes and burns the code after five bad attempts", async () => {
    about = "";
    installHnMock();
    const claimResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const session = cookiesFrom(claimResponse);

    const mint = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ action: "mint" })
    });
    const firstCode = (await mint.json()) as { code: string; pairId: string };
    await env.DB.prepare("UPDATE pair_codes SET expires_at = ? WHERE username = 'alice'")
      .bind(Math.floor(Date.now() / 1000) - 1)
      .run();

    const expired = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        code: firstCode.code,
        pairId: firstCode.pairId
      })
    });
    expect(expired.status).toBe(401);
    expect(
      await env.DB.prepare("SELECT username FROM pair_codes WHERE username = 'alice'").first()
    ).toBeNull();

    const mintAgain = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ action: "mint" })
    });
    const secondCode = (await mintAgain.json()) as { code: string; pairId: string };
    const wrongCode = secondCode.code === "000000" ? "000001" : "000000";

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await SELF.fetch(`${origin}/api/pair`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({
          username: "alice",
          code: wrongCode,
          pairId: secondCode.pairId
        })
      });
      expect(response.status).toBe(401);
    }

    expect(
      await env.DB.prepare("SELECT username FROM pair_codes WHERE username = 'alice'").first()
    ).toBeNull();
    const afterAttempts = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        code: secondCode.code,
        pairId: secondCode.pairId
      })
    });
    expect(afterAttempts.status).toBe(401);
  });

  it("accepts same-site form/pref writes without an Origin header", async () => {
    about = "";
    installHnMock();
    const claim = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const session = cookiesFrom(claim);
    const response = await SELF.fetch(`${origin}/api/prefs`, {
      method: "POST",
      headers: {
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf,
        "sec-fetch-site": "same-origin"
      },
      body: JSON.stringify({ replies: true, storyReplies: true, pushSnippets: false, mutes: [] })
    });
    expect(response.status).toBe(200);
  });

  it("rejects expired and replayed verification proofs", async () => {
    about = "";
    installHnMock();
    const claimResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const session = cookiesFrom(claimResponse);
    const firstData = (await claimResponse.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = firstData.verification.text;
    await env.DB.prepare(
      "UPDATE claim_proofs SET expires_at = ? WHERE username = 'alice' AND purpose = 'verify'"
    )
      .bind(Math.floor(Date.now() / 1000) - 1)
      .run();

    const expired = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ token: firstData.verification.token })
    });
    expect(expired.status).toBe(400);

    const start = await SELF.fetch(`${origin}/api/verify/start`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: "{}"
    });
    const secondData = (await start.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = secondData.verification.text;

    const verified = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ token: secondData.verification.token })
    });
    expect(verified.status).toBe(200);

    const replay = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ token: secondData.verification.token })
    });
    expect(replay.status).toBe(400);
  });

  it("expires idle sessions and refreshes claim activity", async () => {
    about = "";
    installHnMock();
    const claimResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const session = cookiesFrom(claimResponse);
    const claimData = (await claimResponse.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = claimData.verification.text;
    const verify = await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ token: claimData.verification.token })
    });
    expect(verify.status).toBe(200);

    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare("UPDATE claims SET last_seen_at = ? WHERE username = 'alice'").bind(
        now - 40 * 86_400
      ),
      env.DB.prepare("UPDATE claim_tokens SET last_seen_at = ? WHERE username = 'alice'").bind(now)
    ]);

    const active = await SELF.fetch(`${origin}/api/unread`, {
      headers: { cookie: session.cookie }
    });
    expect(active.status).toBe(200);
    const refreshed = await env.DB.prepare(
      "SELECT last_seen_at FROM claims WHERE username = 'alice'"
    ).first<{ last_seen_at: number }>();
    expect(refreshed?.last_seen_at).toBeGreaterThan(now - 10);

    await env.DB.batch([
      env.DB.prepare("UPDATE claims SET last_seen_at = ? WHERE username = 'alice'").bind(
        now - 181 * 86_400
      ),
      env.DB.prepare("UPDATE claim_tokens SET last_seen_at = ? WHERE username = 'alice'").bind(
        now - 181 * 86_400
      )
    ]);
    const expiredVerified = await SELF.fetch(`${origin}/api/unread`, {
      headers: { cookie: session.cookie }
    });
    expect(expiredVerified.status).toBe(401);

    const bobResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "bob" })
    });
    const bob = cookiesFrom(bobResponse);
    await env.DB.batch([
      env.DB.prepare("UPDATE claims SET last_seen_at = ? WHERE username = 'bob'").bind(
        now - 31 * 86_400
      ),
      env.DB.prepare("UPDATE claim_tokens SET last_seen_at = ? WHERE username = 'bob'").bind(
        now - 31 * 86_400
      )
    ]);
    const expiredUnverified = await SELF.fetch(`${origin}/api/unread`, {
      headers: { cookie: bob.cookie }
    });
    expect(expiredUnverified.status).toBe(401);
  });

  it("requires verification and a valid endpoint to subscribe to push", async () => {
    about = "";
    installHnMock();
    const aliceResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const alice = cookiesFrom(aliceResponse);
    const claimData = (await aliceResponse.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = claimData.verification.text;
    await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: alice.cookie,
        "content-type": "application/json",
        "x-csrf-token": alice.csrf
      },
      body: JSON.stringify({ token: claimData.verification.token })
    });

    const bobResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "bob" })
    });
    const bob = cookiesFrom(bobResponse);

    const unverified = await SELF.fetch(`${origin}/api/push/subscribe`, {
      method: "POST",
      headers: {
        origin,
        cookie: bob.cookie,
        "content-type": "application/json",
        "x-csrf-token": bob.csrf
      },
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/wp/abc",
        keys: { p256dh: TEST_P256DH, auth: TEST_AUTH }
      })
    });
    expect(unverified.status).toBe(403);

    const invalid = await SELF.fetch(`${origin}/api/push/subscribe`, {
      method: "POST",
      headers: {
        origin,
        cookie: alice.cookie,
        "content-type": "application/json",
        "x-csrf-token": alice.csrf
      },
      body: JSON.stringify({
        endpoint: "https://evil.example/push",
        keys: { p256dh: TEST_P256DH, auth: TEST_AUTH }
      })
    });
    expect(invalid.status).toBe(400);

    const subscribed = await SELF.fetch(`${origin}/api/push/subscribe`, {
      method: "POST",
      headers: {
        origin,
        cookie: alice.cookie,
        "content-type": "application/json",
        "x-csrf-token": alice.csrf
      },
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/wp/abc",
        keys: { p256dh: TEST_P256DH, auth: TEST_AUTH }
      })
    });
    expect(subscribed.status).toBe(200);
    expect(
      await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'alice'").first()
    ).not.toBeNull();

    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "UPDATE push_subs SET created_at = ?, last_used_at = NULL, disabled_at = ? WHERE username = 'alice'"
    )
      .bind(now - 100 * 86_400, now - 100 * 86_400)
      .run();
    const resubscribed = await SELF.fetch(`${origin}/api/push/subscribe`, {
      method: "POST",
      headers: {
        origin,
        cookie: alice.cookie,
        "content-type": "application/json",
        "x-csrf-token": alice.csrf
      },
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/wp/abc",
        keys: { p256dh: TEST_P256DH, auth: TEST_AUTH }
      })
    });
    expect(resubscribed.status).toBe(200);
    await prune(env, now + 1);
    const active = await env.DB.prepare(
      "SELECT created_at, disabled_at FROM push_subs WHERE username = 'alice'"
    ).first<{ created_at: number; disabled_at: number | null }>();
    expect(active?.created_at).toBeGreaterThan(now - 10);
    expect(active?.disabled_at).toBeNull();

    const unsubscribed = await SELF.fetch(`${origin}/api/push/unsubscribe`, {
      method: "POST",
      headers: {
        origin,
        cookie: alice.cookie,
        "content-type": "application/json",
        "x-csrf-token": alice.csrf
      },
      body: JSON.stringify({ endpoint: "https://fcm.googleapis.com/wp/abc" })
    });
    expect(unsubscribed.status).toBe(200);
    expect(
      await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'alice'").first()
    ).toBeNull();
  });

  it("clears the previous account's push rows when claiming another username", async () => {
    about = "";
    installHnMock();
    const aliceResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const alice = cookiesFrom(aliceResponse);
    const device = await env.DB.prepare(
      "SELECT device_id FROM claim_tokens WHERE username = 'alice'"
    ).first<{ device_id: string }>();
    await env.DB.prepare(
      "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth) VALUES ('alice', ?, 'https://fcm.googleapis.com/wp/switch', ?, ?)"
    )
      .bind(device?.device_id, TEST_P256DH, TEST_AUTH)
      .run();

    const bobResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: {
        origin,
        cookie: alice.cookie,
        "content-type": "application/json",
        "x-csrf-token": alice.csrf
      },
      body: JSON.stringify({ username: "bob" })
    });
    expect(bobResponse.status).toBe(200);

    expect(
      await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'alice'").first()
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT username FROM claims WHERE username = 'bob'").first()
    ).not.toBeNull();
  });

  it("moves an endpoint to the current account on reassignment", async () => {
    about = "";
    installHnMock();
    const aliceResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const alice = cookiesFrom(aliceResponse);
    const aliceClaim = (await aliceResponse.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = aliceClaim.verification.text;
    await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: alice.cookie,
        "content-type": "application/json",
        "x-csrf-token": alice.csrf
      },
      body: JSON.stringify({ token: aliceClaim.verification.token })
    });
    const aliceDevice = await env.DB.prepare(
      "SELECT device_id FROM claim_tokens WHERE username = 'alice'"
    ).first<{ device_id: string }>();
    await env.DB.prepare(
      "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, vapid_fingerprint) VALUES ('alice', ?, 'https://fcm.googleapis.com/wp/moved', ?, ?, ?)"
    )
      .bind(aliceDevice?.device_id, TEST_P256DH, TEST_AUTH, await vapidFingerprint(env))
      .run();

    const bobResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "bob" })
    });
    const bob = cookiesFrom(bobResponse);
    const bobClaim = (await bobResponse.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = bobClaim.verification.text;
    await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: bob.cookie,
        "content-type": "application/json",
        "x-csrf-token": bob.csrf
      },
      body: JSON.stringify({ token: bobClaim.verification.token })
    });

    const reassigned = await SELF.fetch(`${origin}/api/push/subscribe`, {
      method: "POST",
      headers: {
        origin,
        cookie: bob.cookie,
        "content-type": "application/json",
        "x-csrf-token": bob.csrf
      },
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/wp/moved",
        keys: { p256dh: TEST_P256DH, auth: TEST_AUTH }
      })
    });
    expect(reassigned.status).toBe(200);
    expect(
      await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'alice'").first()
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'bob'").first()
    ).not.toBeNull();
  });

  it("enforces the push subscription cap", async () => {
    about = "";
    installHnMock();
    const claimResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const session = cookiesFrom(claimResponse);
    const claimData = (await claimResponse.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = claimData.verification.text;
    await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ token: claimData.verification.token })
    });

    await env.DB.batch(
      Array.from({ length: 10 }, (_, index) =>
        env.DB.prepare(
          "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth) VALUES ('alice', ?, ?, ?, ?)"
        ).bind(
          `device-${index}`,
          `https://fcm.googleapis.com/wp/cap-${index}`,
          TEST_P256DH,
          TEST_AUTH
        )
      )
    );

    const overLimit = await SELF.fetch(`${origin}/api/push/subscribe`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/wp/over-limit",
        keys: { p256dh: TEST_P256DH, auth: TEST_AUTH }
      })
    });
    expect(overLimit.status).toBe(409);

    const refreshOverLimit = await SELF.fetch(`${origin}/api/push/refresh`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-push-refresh": "1"
      },
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/wp/refresh-over-limit",
        keys: { p256dh: TEST_P256DH, auth: TEST_AUTH }
      })
    });
    expect(refreshOverLimit.status).toBe(409);

    await env.DB.prepare("UPDATE push_subs SET disabled_at = ? WHERE username = 'alice'")
      .bind(Math.floor(Date.now() / 1000))
      .run();
    const allowed = await SELF.fetch(`${origin}/api/push/subscribe`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/wp/after-disabled",
        keys: { p256dh: TEST_P256DH, auth: TEST_AUTH }
      })
    });
    expect(allowed.status).toBe(200);
  });

  it("protects push management, refresh, test, and QR endpoints", async () => {
    about = "";
    installHnMock();
    const claimResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const session = cookiesFrom(claimResponse);
    const claimData = (await claimResponse.json()) as {
      verification: { token: string; text: string; secret: string };
    };
    about = claimData.verification.text;
    await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ token: claimData.verification.token })
    });
    const device = await env.DB.prepare(
      "SELECT device_id FROM claim_tokens WHERE username = 'alice'"
    ).first<{ device_id: string }>();
    await env.DB.prepare(
      "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, vapid_fingerprint) VALUES ('alice', ?, 'https://fcm.googleapis.com/wp/manage', ?, ?, ?)"
    )
      .bind(device?.device_id, TEST_P256DH, TEST_AUTH, await vapidFingerprint(env))
      .run();

    const config = await SELF.fetch(`${origin}/api/push/config`);
    expect(config.status).toBe(200);
    expect(((await config.json()) as { publicKey: string }).publicKey).toBeTypeOf("string");

    const noCsrfRevoke = await SELF.fetch(`${origin}/api/devices/revoke-push`, {
      method: "POST",
      headers: { origin, cookie: session.cookie, "content-type": "application/json" },
      body: JSON.stringify({ deviceId: device?.device_id })
    });
    expect(noCsrfRevoke.status).toBe(403);

    const testPush = await SELF.fetch(`${origin}/api/push/test`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: "{}"
    });
    expect(testPush.status).toBe(200);
    expect(await testPush.json()).toEqual({ ok: true, sent: 1 });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const allowed = await SELF.fetch(`${origin}/api/push/test`, {
        method: "POST",
        headers: {
          origin,
          cookie: session.cookie,
          "content-type": "application/json",
          "x-csrf-token": session.csrf
        },
        body: "{}"
      });
      expect(allowed.status).toBe(200);
    }
    const capped = await SELF.fetch(`${origin}/api/push/test`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: "{}"
    });
    expect(capped.status).toBe(409);

    const noRefreshHeader = await SELF.fetch(`${origin}/api/push/refresh`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/wp/manage",
        keys: { p256dh: TEST_P256DH, auth: TEST_AUTH }
      })
    });
    expect(noRefreshHeader.status).toBe(403);

    const refresh = await SELF.fetch(`${origin}/api/push/refresh`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-push-refresh": "1"
      },
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/wp/manage",
        keys: { p256dh: TEST_P256DH, auth: TEST_AUTH }
      })
    });
    expect(refresh.status).toBe(200);

    const qrNoSession = await SELF.fetch(`${origin}/api/pair/qr`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ data: "https://example.com/pair" })
    });
    expect(qrNoSession.status).toBe(401);
    const qr = await SELF.fetch(`${origin}/api/pair/qr`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ data: "https://example.com/pair#code=123456" })
    });
    expect(qr.status).toBe(200);
    expect(qr.headers.get("content-type")).toContain("image/svg+xml");
    const qrInvalid = await SELF.fetch(`${origin}/api/pair/qr`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ data: "x".repeat(513) })
    });
    expect(qrInvalid.status).toBe(400);

    const revoke = await SELF.fetch(`${origin}/api/devices/revoke-push`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ deviceId: device?.device_id })
    });
    expect(revoke.status).toBe(200);
    expect(
      await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'alice'").first()
    ).toBeNull();

    const bob = cookiesFrom(
      await SELF.fetch(`${origin}/api/claim`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ username: "bob" })
      })
    );
    const bobTest = await SELF.fetch(`${origin}/api/push/test`, {
      method: "POST",
      headers: {
        origin,
        cookie: bob.cookie,
        "content-type": "application/json",
        "x-csrf-token": bob.csrf
      },
      body: "{}"
    });
    expect(bobTest.status).toBe(403);
  });

  it("enforces the push cap under concurrent subscribes", async () => {
    about = "";
    installHnMock();
    const claim = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const session = cookiesFrom(claim);
    const claimData = (await claim.json()) as {
      verification: { token: string; text: string };
    };
    about = claimData.verification.text;
    await SELF.fetch(`${origin}/api/verify/check`, {
      method: "POST",
      headers: {
        origin,
        cookie: session.cookie,
        "content-type": "application/json",
        "x-csrf-token": session.csrf
      },
      body: JSON.stringify({ token: claimData.verification.token })
    });

    const fingerprint = await vapidFingerprint(env);
    await env.DB.batch(
      Array.from({ length: 9 }, (_, index) =>
        env.DB.prepare(
          "INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, vapid_fingerprint) VALUES ('alice', ?, ?, ?, ?, ?)"
        ).bind(
          `device-${index}`,
          `https://fcm.googleapis.com/wp/cap-race-${index}`,
          TEST_P256DH,
          TEST_AUTH,
          fingerprint
        )
      )
    );

    const subscribe = (suffix: string) =>
      SELF.fetch(`${origin}/api/push/subscribe`, {
        method: "POST",
        headers: {
          origin,
          cookie: session.cookie,
          "content-type": "application/json",
          "x-csrf-token": session.csrf
        },
        body: JSON.stringify({
          endpoint: `https://fcm.googleapis.com/wp/cap-race-${suffix}`,
          keys: { p256dh: TEST_P256DH, auth: TEST_AUTH }
        })
      });

    const results = await Promise.all([subscribe("new-a"), subscribe("new-b")]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM push_subs WHERE username = 'alice' AND disabled_at IS NULL"
    ).first<{ n: number }>();
    expect(count?.n).toBe(10);
  });

  it("revokes one device and all devices including pairing and push state", async () => {
    about = "";
    installHnMock();
    const firstResponse = await SELF.fetch(`${origin}/api/claim`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" })
    });
    const first = cookiesFrom(firstResponse);

    const mint = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: {
        origin,
        cookie: first.cookie,
        "content-type": "application/json",
        "x-csrf-token": first.csrf
      },
      body: JSON.stringify({ action: "mint" })
    });
    const mintData = (await mint.json()) as { code: string; pairId: string };
    const secondResponse = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", code: mintData.code, pairId: mintData.pairId })
    });
    const second = cookiesFrom(secondResponse);
    expect(secondResponse.status).toBe(200);

    const devicesResponse = await SELF.fetch(`${origin}/api/devices`, {
      headers: { cookie: first.cookie }
    });
    const devices = (await devicesResponse.json()) as {
      devices: Array<{ deviceId: string; current: boolean }>;
    };
    const other = devices.devices.find((device) => !device.current);
    expect(other).toBeTruthy();
    await env.DB.prepare(
      `INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth)
       VALUES ('alice', ?, 'https://push.example/one', 'key', 'auth')`
    )
      .bind(other?.deviceId)
      .run();

    const revoke = await SELF.fetch(`${origin}/api/devices/revoke`, {
      method: "POST",
      headers: {
        origin,
        cookie: first.cookie,
        "content-type": "application/json",
        "x-csrf-token": first.csrf
      },
      body: JSON.stringify({ deviceId: other?.deviceId })
    });
    expect(revoke.status).toBe(200);
    expect(
      (await SELF.fetch(`${origin}/api/unread`, { headers: { cookie: second.cookie } })).status
    ).toBe(401);
    expect(
      (await SELF.fetch(`${origin}/api/unread`, { headers: { cookie: first.cookie } })).status
    ).toBe(200);
    expect(
      await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'alice' AND device_id = ?")
        .bind(other?.deviceId)
        .first()
    ).toBeNull();

    const mintAgain = await SELF.fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: {
        origin,
        cookie: first.cookie,
        "content-type": "application/json",
        "x-csrf-token": first.csrf
      },
      body: JSON.stringify({ action: "mint" })
    });
    expect(mintAgain.status).toBe(200);
    const revokeAll = await SELF.fetch(`${origin}/api/devices/revoke-all`, {
      method: "POST",
      headers: {
        origin,
        cookie: first.cookie,
        "content-type": "application/json",
        "x-csrf-token": first.csrf
      },
      body: "{}"
    });
    expect(revokeAll.status).toBe(200);
    expect(
      (await SELF.fetch(`${origin}/api/unread`, { headers: { cookie: first.cookie } })).status
    ).toBe(401);
    expect(
      await env.DB.prepare("SELECT username FROM pair_codes WHERE username = 'alice'").first()
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'alice'").first()
    ).toBeNull();
  });

  it("backfills at most 200 submissions and tolerates missing items", async () => {
    const submitted = Array.from({ length: 250 }, (_, index) => 1000 + index);
    let calls = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      const match = url.match(/\/item\/(\d+)\.json/);
      if (!match) {
        return new Response("not found", { status: 404 });
      }
      calls += 1;
      const id = Number(match[1]);
      if (id % 10 === 0) {
        return new Response("null", { headers: { "content-type": "application/json" } });
      }
      return json({
        id,
        type: "comment",
        by: "alice",
        parent: 1,
        time: 1,
        text: "comment"
      });
    });
    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', 1, 1)"
    ).run();
    await backfillClaim(env, "alice", { id: "alice", created: 1, karma: 1, about: "", submitted });

    const backfilled = await env.DB.prepare(
      "SELECT backfilled_at FROM claims WHERE username = 'alice'"
    ).first<{ backfilled_at: number | null }>();
    const comments = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM claimed_comments WHERE username = 'alice'"
    ).first<{ n: number }>();
    expect(calls).toBe(200);
    expect(backfilled?.backfilled_at).toBeTypeOf("number");
    expect(comments?.n).toBe(180);
  });
});
