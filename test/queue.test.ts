import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PushMessage } from "../src/shared/queue";
import { handleQueue, pushPayloadData } from "../src/worker/queue";
import { vapidFingerprint } from "../src/shared/push";

function base64url(value: ArrayBuffer | Uint8Array): string {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function pushEnv() {
  return { ...env };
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

async function insertSubscription(endpoint: string, fingerprintOverride?: string): Promise<number> {
  const keys = await subscriptionKeys();
  const fingerprint = fingerprintOverride ?? (await vapidFingerprint(env));
  const result = await env.DB.prepare(
    `INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, vapid_fingerprint)
     VALUES ('alice', 'device', ?, ?, ?, ?)
     RETURNING id`
  )
    .bind(endpoint, keys.p256dh, keys.auth, fingerprint)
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

function topicMessage(subscriptionId: number, digestId: number): PushMessage {
  return {
    ...message(subscriptionId),
    kind: "topic",
    digestId,
    commentId: 0,
    storyId: 0,
    title: "1 new story in AI",
    tag: `t${digestId}`,
    url: `/notifications?filter=topics&digest=${digestId}#digest-${digestId}`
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
  await env.DB.batch([
    env.DB.prepare("DELETE FROM push_subs"),
    env.DB.prepare("DELETE FROM topic_digest_items WHERE username = 'alice'"),
    env.DB.prepare("DELETE FROM topic_digests WHERE username = 'alice'"),
    env.DB.prepare("DELETE FROM topic_subscriptions WHERE username = 'alice'")
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function insertTopicDigest(readAt: number | null, subscribe: boolean): Promise<number> {
  const digest = await env.DB.prepare(
    `INSERT INTO topic_digests
       (username, window_start, story_count, created_at, read_at, push_state)
     VALUES ('alice', 0, 1, 1, ?, 'queued')
     RETURNING id`
  )
    .bind(readAt)
    .first<{ id: number }>();
  await env.DB.prepare(
    `INSERT INTO topic_digest_items
       (digest_id, username, story_id, topic_id, topic_label, score, rank)
     VALUES (?, 'alice', 1, 'ai', 'AI', 0.9, 0)`
  )
    .bind(digest?.id)
    .run();
  if (subscribe) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO topic_subscriptions (username, topic_id) VALUES ('alice', 'ai')"
    ).run();
  }
  return digest?.id ?? 0;
}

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

  it("carries topic kind and digest id into the encrypted payload data", () => {
    expect(
      pushPayloadData({ ...message(1), kind: "topic", digestId: 55, tag: "t55" })
    ).toMatchObject({
      kind: "topic",
      digestId: 55,
      tag: "t55"
    });

    const reply = pushPayloadData(message(1));
    expect(reply).not.toHaveProperty("kind");
    expect(reply).not.toHaveProperty("digestId");
  });

  it("suppresses a topic push for a digest read after enqueue", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/topic-read");
    const digestId = await insertTopicDigest(1, true);
    const testEnv = await pushEnv();
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requests.push(url);
      return new Response("", { status: 201 });
    });

    const queued = batch(topicMessage(id, digestId));
    await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);

    expect(requests).toEqual([]);
    expect(queued.messages[0]?.ack).toHaveBeenCalled();
    expect(
      await env.DB.prepare("SELECT push_state FROM topic_digests WHERE id = ?")
        .bind(digestId)
        .first<{ push_state: string }>()
    ).toMatchObject({ push_state: "suppressed" });
  });

  it("suppresses a topic push after the user unsubscribes", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/topic-unsub");
    const digestId = await insertTopicDigest(null, false);
    const testEnv = await pushEnv();
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requests.push(url);
      return new Response("", { status: 201 });
    });

    const queued = batch(topicMessage(id, digestId));
    await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);

    expect(requests).toEqual([]);
    expect(queued.messages[0]?.ack).toHaveBeenCalled();
    expect(
      await env.DB.prepare("SELECT push_state FROM topic_digests WHERE id = ?")
        .bind(digestId)
        .first<{ push_state: string }>()
    ).toMatchObject({ push_state: "suppressed" });
  });

  it("sends a topic push while the digest is unread and subscribed", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/topic-live");
    const digestId = await insertTopicDigest(null, true);
    const testEnv = await pushEnv();
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requests.push(url);
      return new Response("", { status: 201 });
    });

    const queued = batch(topicMessage(id, digestId));
    await handleQueue(queued, testEnv as typeof env, {} as ExecutionContext);

    expect(requests).toEqual(["https://fcm.googleapis.com/wp/topic-live"]);
    expect(queued.messages[0]?.ack).toHaveBeenCalled();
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

    expect(queued.messages[0]?.ack).toHaveBeenCalled();
    expect(queued.messages[0]?.retry).not.toHaveBeenCalled();
    const row = await env.DB.prepare("SELECT disabled_at FROM push_subs WHERE id = ?")
      .bind(id)
      .first<{ disabled_at: number | null }>();
    expect(row?.disabled_at).toBeTypeOf("number");
    expect(
      await env.DB.prepare("SELECT id FROM push_dlq WHERE subscription_id = ?").bind(id).first()
    ).not.toBeNull();
  });

  it("disables subscriptions made with an old VAPID fingerprint", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/old-vapid", "old");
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
    expect(
      await env.DB.prepare(
        "SELECT id FROM push_dlq WHERE subscription_id = ? AND reason = 'payload_rejected'"
      )
        .bind(id)
        .first()
    ).not.toBeNull();
  });

  it("writes terminal auth and generic failures to push_dlq", async () => {
    const id = await insertSubscription("https://fcm.googleapis.com/wp/terminal");
    const testEnv = await pushEnv();
    vi.stubGlobal("fetch", async () => new Response("", { status: 401 }));
    const auth = batch(message(id), 10);
    await handleQueue(auth, testEnv as typeof env, {} as ExecutionContext);
    expect(auth.messages[0]?.ack).toHaveBeenCalled();
    expect(
      await env.DB.prepare(
        "SELECT id FROM push_dlq WHERE subscription_id = ? AND reason = 'status_401'"
      )
        .bind(id)
        .first()
    ).not.toBeNull();

    vi.stubGlobal("fetch", async () => {
      throw new Error("network");
    });
    const generic = batch(message(id), 10);
    await handleQueue(generic, testEnv as typeof env, {} as ExecutionContext);
    expect(generic.messages[0]?.ack).toHaveBeenCalled();
    expect(
      await env.DB.prepare(
        "SELECT id FROM push_dlq WHERE subscription_id = ? AND reason = 'delivery_error'"
      )
        .bind(id)
        .first()
    ).not.toBeNull();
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

it("acknowledges a message whose subscription was purged", async () => {
  const id = await insertSubscription("https://fcm.googleapis.com/wp/purged");
  await env.DB.prepare("DELETE FROM push_subs WHERE id = ?").bind(id).run();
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
});

it("rechecks the subscription immediately before sending", async () => {
  const id = await insertSubscription("https://fcm.googleapis.com/wp/recheck");
  await env.DB.prepare("DELETE FROM push_subs WHERE id = ?").bind(id).run();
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
});

it("stops an in-flight send when the subscription is purged", async () => {
  const id = await insertSubscription("https://fcm.googleapis.com/wp/in-flight");
  const base = await pushEnv();
  const testEnv = { ...base, PUSH_TEST_DELAY_MS: "80" } as typeof env;
  let calls = 0;
  vi.stubGlobal("fetch", async () => {
    calls += 1;
    return new Response("", { status: 201 });
  });

  const queued = batch(message(id));
  const processing = handleQueue(queued, testEnv, {} as ExecutionContext);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await env.DB.prepare("DELETE FROM push_subs WHERE id = ?").bind(id).run();
  await processing;

  expect(calls).toBe(0);
  expect(queued.messages[0]?.ack).toHaveBeenCalled();
});
