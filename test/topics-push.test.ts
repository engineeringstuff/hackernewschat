import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES } from "../src/shared/prefs";
import { vapidFingerprint, verifyPushClick } from "../src/shared/push";
import type { PushMessage } from "../src/shared/queue";
import { TOPIC_CONFIG_DEFAULTS } from "../src/shared/topics";
import { enqueuePush } from "../src/ticker/push";
import { runTopicPush } from "../src/worker/topics/push";

const username = "topic-push";
const config = { ...TOPIC_CONFIG_DEFAULTS, enabled: true };

async function reset(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM topic_digest_items WHERE username = ?").bind(username),
    env.DB.prepare("DELETE FROM topic_digests WHERE username = ?").bind(username),
    env.DB.prepare("DELETE FROM push_subs WHERE username = ?").bind(username),
    env.DB.prepare("DELETE FROM cap_counters WHERE username = ?").bind(username),
    env.DB.prepare("DELETE FROM claims WHERE username = ?").bind(username)
  ]);
}

beforeEach(reset);
afterEach(reset);

describe("runTopicPush", () => {
  it("does nothing when disabled", async () => {
    const sendBatch = vi.fn();
    await runTopicPush({ ...env, PUSH_QUEUE: { sendBatch } } as unknown as typeof env, {
      ...config,
      enabled: false
    });
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it("marks a digest terminal when there are no push subscriptions", async () => {
    const digest = await env.DB.prepare(
      `INSERT INTO topic_digests
         (username, window_start, story_count, created_at, push_state, next_push_attempt_at)
       VALUES (?, 0, 1, 0, 'pending', 0)
       RETURNING id`
    )
      .bind(username)
      .first<{ id: number }>();

    await env.DB.prepare(
      `INSERT INTO topic_digest_items
         (digest_id, username, story_id, topic_id, topic_label, score,
          story_title, story_url, story_author, rank)
       VALUES (?, ?, 42, 'ai', 'AI', 0.9, 'AI story', NULL, 'pg', 0)`
    )
      .bind(digest?.id, username)
      .run();

    await runTopicPush(env, config);

    const row = await env.DB.prepare(
      "SELECT push_state, push_handled_at, push_attempts FROM topic_digests WHERE id = ?"
    )
      .bind(digest?.id)
      .first<{
        push_state: string;
        push_handled_at: number | null;
        push_attempts: number;
      }>();

    expect(row?.push_state).toBe("no_subscriptions");
    expect(row?.push_handled_at).toEqual(expect.any(Number));
    expect(row?.push_attempts).toBe(0);
  });

  it("suppresses read digests without enqueuing a push", async () => {
    const digest = await env.DB.prepare(
      `INSERT INTO topic_digests
         (username, window_start, story_count, created_at, read_at, push_state, next_push_attempt_at)
       VALUES (?, 0, 1, 0, 1, 'pending', 0)
       RETURNING id`
    )
      .bind(username)
      .first<{ id: number }>();
    const sendBatch = vi.fn().mockResolvedValue(undefined);
    const pushEnv = {
      ...env,
      PUSH_QUEUE: { sendBatch }
    } as unknown as typeof env;

    await runTopicPush(pushEnv, config);

    expect(sendBatch).not.toHaveBeenCalled();
    const row = await env.DB.prepare(
      "SELECT push_state, push_handled_at FROM topic_digests WHERE id = ?"
    )
      .bind(digest?.id)
      .first<{ push_state: string; push_handled_at: number | null }>();
    expect(row?.push_state).toBe("suppressed");
    expect(row?.push_handled_at).toEqual(expect.any(Number));
  });

  it("retries then exhausts a failing digest push", async () => {
    const now = Math.floor(Date.now() / 1000);
    const fingerprint = await vapidFingerprint(env);
    await env.DB.prepare(
      `INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, vapid_fingerprint)
       VALUES (?, 'device', 'https://fcm.googleapis.com/wp/topic-retry', 'key', 'auth', ?)`
    )
      .bind(username, fingerprint)
      .run();
    const digest = await env.DB.prepare(
      `INSERT INTO topic_digests
         (username, window_start, story_count, created_at, push_state, next_push_attempt_at)
       VALUES (?, 0, 1, 0, 'pending', 0)
       RETURNING id`
    )
      .bind(username)
      .first<{ id: number }>();
    await env.DB.prepare(
      `INSERT INTO topic_digest_items
         (digest_id, username, story_id, topic_id, topic_label, score,
          story_title, story_url, story_author, rank)
       VALUES (?, ?, 42, 'ai', 'AI', 0.9, 'AI story', NULL, 'pg', 0)`
    )
      .bind(digest?.id, username)
      .run();

    const sendBatch = vi.fn().mockRejectedValue(new Error("queue down"));
    const pushEnv = {
      ...env,
      PUSH_QUEUE: { sendBatch }
    } as unknown as typeof env;
    const retryConfig = { ...config, pushMaxAttempts: 2 };
    vi.stubGlobal("fetch", async () => new Response("ok"));

    await runTopicPush(pushEnv, retryConfig);

    const retry = await env.DB.prepare(
      "SELECT push_state, push_attempts, push_handled_at, next_push_attempt_at FROM topic_digests WHERE id = ?"
    )
      .bind(digest?.id)
      .first<{
        push_state: string;
        push_attempts: number;
        push_handled_at: number | null;
        next_push_attempt_at: number;
      }>();
    expect(retry).toMatchObject({
      push_state: "failed",
      push_attempts: 1,
      push_handled_at: null
    });
    expect(retry?.next_push_attempt_at).toBeGreaterThan(now);

    await env.DB.prepare("UPDATE topic_digests SET next_push_attempt_at = 0 WHERE id = ?")
      .bind(digest?.id)
      .run();
    await runTopicPush(pushEnv, retryConfig);

    const exhausted = await env.DB.prepare(
      "SELECT push_state, push_attempts, push_handled_at FROM topic_digests WHERE id = ?"
    )
      .bind(digest?.id)
      .first<{ push_state: string; push_attempts: number; push_handled_at: number | null }>();
    expect(exhausted?.push_state).toBe("exhausted");
    expect(exhausted?.push_attempts).toBe(2);
    expect(exhausted?.push_handled_at).toEqual(expect.any(Number));
  });

  it("enqueues a signed topic digest push with a digest click URL", async () => {
    const now = Math.floor(Date.now() / 1000);
    const fingerprint = await vapidFingerprint(env);
    const subscription = await env.DB.prepare(
      `INSERT INTO push_subs (username, device_id, endpoint, p256dh, auth, vapid_fingerprint)
       VALUES (?, 'device', 'https://fcm.googleapis.com/wp/topic', 'key', 'auth', ?)
       RETURNING id`
    )
      .bind(username, fingerprint)
      .first<{ id: number }>();
    expect(subscription?.id).toBeTypeOf("number");

    const sendBatch = vi.fn().mockResolvedValue(undefined);
    const pushEnv = {
      ...env,
      PUSH_QUEUE: { sendBatch }
    } as unknown as typeof env;

    const status = await enqueuePush(pushEnv, {
      username,
      notificationId: 0,
      commentId: 0,
      storyId: null,
      author: "",
      storyTitle: null,
      snippet: null,
      prefs: DEFAULT_PREFERENCES,
      now,
      kind: "topic",
      digestId: 55,
      count: 2,
      title: "2 new stories in AI",
      body: "Story one · Story two"
    });

    expect(status).toBe("enqueued");
    expect(sendBatch).toHaveBeenCalledTimes(1);
    const messages = sendBatch.mock.calls[0]?.[0] as Array<{ body: PushMessage }>;
    expect(messages).toHaveLength(1);

    const message = messages[0]?.body;
    expect(message).toMatchObject({
      username,
      kind: "topic",
      digestId: 55,
      tag: "t55",
      title: "2 new stories in AI"
    });
    expect(message?.url).toContain("/notifications?filter=topics");
    expect(message?.url).toContain("digest=55");
    expect(message?.url).toContain("#digest-55");

    const url = new URL(String(message?.url), "https://example.com");
    const expiresAt = Number(url.searchParams.get("exp"));
    const signature = url.searchParams.get("sig") ?? "";
    expect(
      await verifyPushClick(
        pushEnv,
        subscription?.id ?? 0,
        expiresAt,
        signature,
        null,
        55,
        now,
        "topic"
      )
    ).toBe(true);
    expect(
      await verifyPushClick(
        pushEnv,
        subscription?.id ?? 0,
        expiresAt,
        signature,
        null,
        55,
        now,
        "reply"
      )
    ).toBe(false);
  });
});
