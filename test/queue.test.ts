import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PushMessage } from "../src/shared/queue";
import { handleQueue } from "../src/worker/queue";

function base64url(value: ArrayBuffer | Uint8Array): string {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function pushEnv() {
  const vapid = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify"
  ])) as CryptoKeyPair;
  const privateKey = (await crypto.subtle.exportKey("jwk", vapid.privateKey)) as JsonWebKey;
  const publicKey = (await crypto.subtle.exportKey("raw", vapid.publicKey)) as ArrayBuffer;
  return {
    ...env,
    VAPID_PUBLIC_KEY: base64url(publicKey),
    VAPID_PRIVATE_KEY: privateKey.d as string,
    VAPID_SUBJECT: "mailto:test@example.com"
  };
}

async function subscriptionKeys() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits"
  ])) as CryptoKeyPair;
  const p256dh = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;
  return {
    p256dh: base64url(p256dh),
    auth: base64url(crypto.getRandomValues(new Uint8Array(16)))
  };
}

async function insertSubscription(endpoint: string): Promise<number> {
  const keys = await subscriptionKeys();
  const result = await env.DB.prepare(
    `INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth)
     VALUES ('alice', 'device', ?, ?, ?)
     RETURNING id`
  )
    .bind(endpoint, keys.p256dh, keys.auth)
    .run<{ id: number }>();
  return result.results?.[0]?.id as number;
}

function message(subscriptionId: number): PushMessage {
  return {
    notificationId: 1,
    username: "alice",
    subscriptionId,
    commentId: 10,
    storyId: 20,
    storyTitle: "Story",
    title: "New reply from bob",
    body: "Snippet",
    url: "/item?id=20&ref=push&sub=1&sig=abc&exp=1#comment-10",
    tag: "s20",
    createdAt: 1
  };
}

function batch(body: PushMessage, attempts = 1) {
  return {
    messages: [
      {
        body,
        attempts,
        ack: vi.fn(),
        retry: vi.fn()
      }
    ]
  } as unknown as MessageBatch<PushMessage>;
}

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM push_subs").run();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("push queue", () => {
  it("sends an encrypted push and acknowledges success", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/queue");
    const testEnv = await pushEnv();
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      requests.push({ url, init });
      return new Response("", { status: 201 });
    });

    const queued = batch(message(id));
    await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);

    expect(requests[0]?.url).toBe("https://fcm.googleapis.com/wp/queue");
    expect(requests[0]?.init?.headers).toMatchObject({
      ttl: "86400",
      urgency: "normal",
      "content-encoding": "aes128gcm"
    });
    expect(queued.messages[0]?.ack).toHaveBeenCalled();
    expect(queued.messages[0]?.retry).not.toHaveBeenCalled();
  });

  it("deletes a subscription on 410 Gone", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/410");
    const testEnv = await pushEnv();
    vi.stubGlobal("fetch", async () => new Response("", { status: 410 }));

    const queued = batch(message(id));
    await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);

    expect(queued.messages[0]?.ack).toHaveBeenCalled();
    expect(
      await env.DB.prepare("SELECT id FROM push_subs WHERE id = ?").bind(id).first()
    ).toBeNull();
  });

  it("retries an early 404 without disabling the subscription", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/404-early");
    const testEnv = await pushEnv();
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));

    const queued = batch(message(id), 1);
    await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);

    expect(queued.messages[0]?.retry).toHaveBeenCalled();
    const row = await env.DB.prepare("SELECT disabled_at FROM push_subs WHERE id = ?")
      .bind(id)
      .first<{ disabled_at: number | null }>();
    expect(row?.disabled_at).toBeNull();
  });

  it("disables a subscription after repeated 404 responses", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/404");
    const testEnv = await pushEnv();
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));

    const queued = batch(message(id), 10);
    await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);

    expect(queued.messages[0]?.retry).toHaveBeenCalled();
    expect(queued.messages[0]?.ack).not.toHaveBeenCalled();
    const row = await env.DB.prepare("SELECT disabled_at FROM push_subs WHERE id = ?")
      .bind(id)
      .first<{ disabled_at: number | null }>();
    expect(row?.disabled_at).toBeTypeOf("number");
  });

  it("disables invalid stored key material without calling the provider", async () => {
    const result = await env.DB.prepare(
      `INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth)
       VALUES ('alice', 'device', 'https://fcm.googleapis.com/wp/bad-keys', 'bad', 'bad')
       RETURNING id`
    ).run<{ id: number }>();
    const id = result.results?.[0]?.id as number;
    const testEnv = await pushEnv();
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      return new Response("", { status: 201 });
    });

    const queued = batch(message(id));
    await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);

    expect(calls).toBe(0);
    expect(queued.messages[0]?.ack).toHaveBeenCalled();
    const row = await env.DB.prepare("SELECT disabled_at FROM push_subs WHERE id = ?")
      .bind(id)
      .first<{ disabled_at: number | null }>();
    expect(row?.disabled_at).toBeTypeOf("number");
  });

  it("retries 400/403 without disabling and honors 429 Retry-After", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/retry-status");
    const testEnv = await pushEnv();

    for (const status of [400, 403]) {
      vi.stubGlobal("fetch", async () => new Response("", { status }));
      const queued = batch(message(id), 1);
      await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);
      expect(queued.messages[0]?.retry).toHaveBeenCalled();
      const row = await env.DB.prepare("SELECT disabled_at FROM push_subs WHERE id = ?")
        .bind(id)
        .first<{ disabled_at: number | null }>();
      expect(row?.disabled_at).toBeNull();
    }

    vi.stubGlobal(
      "fetch",
      async () => new Response("", { status: 429, headers: { "retry-after": "120" } })
    );
    const queued = batch(message(id), 1);
    await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);
    expect(queued.messages[0]?.retry).toHaveBeenCalledWith({ delaySeconds: 120 });
  });

  it("acknowledges 413 payload failures as permanent", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/413");
    const testEnv = await pushEnv();
    vi.stubGlobal("fetch", async () => new Response("", { status: 413 }));

    const queued = batch(message(id), 1);
    await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);

    expect(queued.messages[0]?.ack).toHaveBeenCalled();
    expect(queued.messages[0]?.retry).not.toHaveBeenCalled();
  });

  it("does not disable subscriptions on 401 auth failures", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/401");
    const testEnv = await pushEnv();
    vi.stubGlobal("fetch", async () => new Response("", { status: 401 }));

    const queued = batch(message(id), 1);
    await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);

    expect(queued.messages[0]?.retry).toHaveBeenCalled();
    const row = await env.DB.prepare("SELECT disabled_at FROM push_subs WHERE id = ?")
      .bind(id)
      .first<{ disabled_at: number | null }>();
    expect(row?.disabled_at).toBeNull();
  });
});
