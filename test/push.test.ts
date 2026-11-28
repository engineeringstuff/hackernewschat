import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  pushClickUrl,
  pushConfigured,
  signPushClick,
  validatePushEndpoint,
  validatePushKeys,
  vapidKeyPairValid,
  verifyPushClick
} from "../src/shared/push";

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

  it("builds a signed item URL with the comment anchor", async () => {
    const url = await pushClickUrl(env, 7, 42, 99, 1_700_000_000);
    expect(url).toContain("/item?id=42&ref=push&sub=7&sig=");
    expect(url).toContain("&exp=1700086400&comment=99#comment-99");
  });
});
