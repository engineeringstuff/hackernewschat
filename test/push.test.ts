import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  pushClickUrl,
  pushDigestClickUrl,
  pushConfigured,
  signPushClick,
  validatePushEndpoint,
  validatePushKeys,
  vapidKeyPairValid,
  verifyPushClick
} from "../src/shared/push";

async function legacyClickSignature(
  subscriptionId: number,
  expiresAt: number,
  storyId: number | null,
  commentId: number
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.CLICK_HMAC_SECRET as string),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${subscriptionId}:${expiresAt}:${storyId ?? 0}:${commentId}`)
  );
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("push validation and click signatures", () => {
  it("accepts known push services and rejects unsafe endpoints", () => {
    expect(validatePushEndpoint("https://fcm.googleapis.com/wp/abc123")).toBe(
      "https://fcm.googleapis.com/wp/abc123"
    );
    expect(validatePushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(
      "https://updates.push.services.mozilla.com/wpush/v2/abc"
    );
    expect(validatePushEndpoint("https://web.push.apple.com/abc")).toBe(
      "https://web.push.apple.com/abc"
    );

    expect(validatePushEndpoint("http://fcm.googleapis.com/wp/abc")).toBeNull();
    expect(validatePushEndpoint("https://127.0.0.1/push")).toBeNull();
    expect(validatePushEndpoint("https://localhost/push")).toBeNull();
    expect(validatePushEndpoint("https://evil.example/push")).toBeNull();
    expect(validatePushEndpoint("https://fcm.googleapis.com:8443/wp/abc")).toBeNull();
    expect(validatePushEndpoint("https://user:pass@fcm.googleapis.com/wp/abc")).toBeNull();
  });

  it("rejects mismatched VAPID key pairs", async () => {
    await expect(vapidKeyPairValid(env)).resolves.toBe(true);
    const mismatched = {
      ...env,
      VAPID_PRIVATE_KEY: "A".repeat(43)
    } as typeof env;
    await expect(vapidKeyPairValid(mismatched)).resolves.toBe(false);
    expect(pushConfigured(mismatched)).toBe(true);
  });

  it("validates exact subscription key material", () => {
    const p256dh =
      "BNnGfcajj19zV0NaaUh0pPUJfM8AWsZWbluHgeleobiOdO0KUiKT4JbDd_4zAq_7Q6R0r17mZJnlCw01w5r3gNw";
    const auth = "r5x_P7WsKVia5oO5irSRbg";
    expect(validatePushKeys(p256dh, auth)).toBe(true);
    expect(validatePushKeys("A".repeat(87), auth)).toBe(false);
    expect(validatePushKeys("A" + p256dh.slice(1), auth)).toBe(false);
    expect(validatePushKeys(p256dh, "A".repeat(23))).toBe(false);
    expect(validatePushKeys(null, auth)).toBe(false);
  });

  it("signs and verifies click attribution with expiry and tamper rejection", async () => {
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + 60;
    const signature = await signPushClick(env, 7, expiresAt, 42, 99);
    expect(signature).toHaveLength(64);
    await expect(
      verifyPushClick(env, 7, expiresAt, signature as string, 42, 99, now)
    ).resolves.toBe(true);
    await expect(
      verifyPushClick(env, 7, expiresAt, signature as string, 41, 99, now)
    ).resolves.toBe(false);
    await expect(
      verifyPushClick(env, 8, expiresAt, signature as string, 42, 99, now)
    ).resolves.toBe(false);
    await expect(
      verifyPushClick(env, 7, expiresAt, signature as string, 42, 99, expiresAt + 1)
    ).resolves.toBe(false);
    await expect(verifyPushClick(env, 7, expiresAt, "0".repeat(64), 42, 99, now)).resolves.toBe(
      false
    );
  });

  it("accepts legacy reply signatures during rollout", async () => {
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + 60;
    const signature = await legacyClickSignature(7, expiresAt, 42, 99);

    await expect(verifyPushClick(env, 7, expiresAt, signature, 42, 99, now)).resolves.toBe(true);
    await expect(verifyPushClick(env, 7, expiresAt, signature, 42, 99, now, "topic")).resolves.toBe(
      false
    );
  });

  it("records and de-duplicates an attributed click", async () => {
    const now = Math.floor(Date.now() / 1000);
    const p256dh =
      "BNnGfcajj19zV0NaaUh0pPUJfM8AWsZWbluHgeleobiOdO0KUiKT4JbDd_4zAq_7Q6R0r17mZJnlCw01w5r3gNw";
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('alice', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        `INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth)
         VALUES ('alice', 'device', 'https://fcm.googleapis.com/wp/click-api', ?, ?)`
      ).bind(p256dh, "r5x_P7WsKVia5oO5irSRbg")
    ]);
    const row = await env.DB.prepare("SELECT id FROM push_subs WHERE username = 'alice'").first<{
      id: number;
    }>();
    const signature = await signPushClick(env, row?.id as number, now + 60, 42, 99);
    const body = {
      subscriptionId: row?.id,
      expiresAt: now + 60,
      signature,
      storyId: 42,
      commentId: 99
    };

    const missingHeader = await SELF.fetch("https://example.com/api/push/click", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    expect(missingHeader.status).toBe(403);

    const first = await SELF.fetch("https://example.com/api/push/click", {
      method: "POST",
      headers: { "content-type": "application/json", "x-push-click": "1" },
      body: JSON.stringify(body)
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });

    const replay = await SELF.fetch("https://example.com/api/push/click", {
      method: "POST",
      headers: { "content-type": "application/json", "x-push-click": "1" },
      body: JSON.stringify(body)
    });
    expect(await replay.json()).toEqual({ ok: false });

    const secondSignature = await signPushClick(env, row?.id as number, now + 60, 42, 100);
    const second = await SELF.fetch("https://example.com/api/push/click", {
      method: "POST",
      headers: { "content-type": "application/json", "x-push-click": "1" },
      body: JSON.stringify({ ...body, signature: secondSignature, commentId: 100 })
    });
    expect(await second.json()).toEqual({ ok: true });

    const alternatingReplay = await SELF.fetch("https://example.com/api/push/click", {
      method: "POST",
      headers: { "content-type": "application/json", "x-push-click": "1" },
      body: JSON.stringify(body)
    });
    expect(await alternatingReplay.json()).toEqual({ ok: false });

    const claim = await env.DB.prepare(
      "SELECT last_seen_at FROM claims WHERE username = 'alice'"
    ).first<{ last_seen_at: number }>();
    expect(claim?.last_seen_at).toBeGreaterThan(now - 10);
  });

  it("records the topic click kind", async () => {
    const now = Math.floor(Date.now() / 1000);
    const p256dh =
      "BNnGfcajj19zV0NaaUh0pPUJfM8AWsZWbluHgeleobiOdO0KUiKT4JbDd_4zAq_7Q6R0r17mZJnlCw01w5r3gNw";
    const subscription = await env.DB.prepare(
      `INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth)
       VALUES ('topic-click', 'device', 'https://fcm.googleapis.com/wp/topic-click-api', ?, ?)
       RETURNING id`
    )
      .bind(p256dh, "r5x_P7WsKVia5oO5irSRbg")
      .first<{ id: number }>();
    const signature = await signPushClick(env, subscription?.id ?? 0, now + 60, null, 55, "topic");

    const response = await SELF.fetch("https://example.com/api/push/click", {
      method: "POST",
      headers: { "content-type": "application/json", "x-push-click": "1" },
      body: JSON.stringify({
        subscriptionId: subscription?.id,
        expiresAt: now + 60,
        signature,
        storyId: null,
        commentId: 55,
        digestId: 55
      })
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });

    const click = await env.DB.prepare("SELECT kind FROM push_clicks WHERE subscription_id = ?")
      .bind(subscription?.id)
      .first<{ kind: string }>();
    expect(click?.kind).toBe("topic");
  });

  it("builds a signed item URL with the comment anchor", async () => {
    const url = await pushClickUrl(env, 7, 42, 99, 1_700_000_000);
    expect(url).toContain("/item?id=42&ref=push&sub=7&sig=");
    expect(url).toContain("&exp=1700086400&comment=99#comment-99");
  });

  it("builds and verifies a signed topic digest URL", async () => {
    const url = await pushDigestClickUrl(env, 7, 55, 1_700_000_000);
    expect(url).toContain("/notifications?filter=topics&ref=push&sub=7&sig=");
    expect(url).toContain("&digest=55#digest-55");

    const parsed = new URL(url as string, "https://example.com");
    const verified = await verifyPushClick(
      env,
      7,
      Number(parsed.searchParams.get("exp")),
      parsed.searchParams.get("sig") ?? "",
      null,
      55,
      1_700_000_000,
      "topic"
    );
    expect(verified).toBe(true);
    await expect(
      verifyPushClick(
        env,
        7,
        Number(parsed.searchParams.get("exp")),
        parsed.searchParams.get("sig") ?? "",
        null,
        55,
        1_700_000_000,
        "reply"
      )
    ).resolves.toBe(false);
  });

  it("records a digest click and marks the digest read", async () => {
    const now = Math.floor(Date.now() / 1000);
    const p256dh =
      "BNnGfcajj19zV0NaaUh0pPUJfM8AWsZWbluHgeleobiOdO0KUiKT4JbDd_4zAq_7Q6R0r17mZJnlCw01w5r3gNw";
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO claims (username, created_at, notify_since) VALUES ('digest-click', ?, ?)"
      ).bind(now, now),
      env.DB.prepare(
        `INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth)
         VALUES ('digest-click', 'device-digest', 'https://fcm.googleapis.com/wp/digest-click', ?, ?)`
      ).bind(p256dh, "r5x_P7WsKVia5oO5irSRbg")
    ]);
    const subscription = await env.DB.prepare(
      "SELECT id FROM push_subs WHERE username = 'digest-click'"
    ).first<{ id: number }>();
    const digest = await env.DB.prepare(
      `INSERT INTO topic_digests (username, window_start, story_count, created_at)
       VALUES ('digest-click', 0, 1, ?) RETURNING id`
    )
      .bind(now)
      .first<{ id: number }>();
    const digestId = digest?.id as number;
    const url = await pushDigestClickUrl(env, subscription?.id as number, digestId, now);
    const parsed = new URL(url as string, "https://example.com");
    const body = {
      subscriptionId: subscription?.id,
      expiresAt: Number(parsed.searchParams.get("exp")),
      signature: parsed.searchParams.get("sig"),
      commentId: digestId,
      digestId
    };

    const first = await SELF.fetch("https://example.com/api/push/click", {
      method: "POST",
      headers: { "content-type": "application/json", "x-push-click": "1" },
      body: JSON.stringify(body)
    });
    expect(await first.json()).toEqual({ ok: true });

    const row = await env.DB.prepare("SELECT read_at FROM topic_digests WHERE id = ?")
      .bind(digestId)
      .first<{ read_at: number | null }>();
    expect(row?.read_at).toEqual(expect.any(Number));

    const replay = await SELF.fetch("https://example.com/api/push/click", {
      method: "POST",
      headers: { "content-type": "application/json", "x-push-click": "1" },
      body: JSON.stringify(body)
    });
    expect(await replay.json()).toEqual({ ok: false });
  });
});
