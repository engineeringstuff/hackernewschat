import type { Env } from "../shared/env";
import { TOPIC } from "../shared/config";
import { errorMessage, log } from "../shared/log";
import type { Preferences } from "../shared/prefs";
import {
  PUSH_HOURLY_LIMIT,
  PUSH_MAX_SUBSCRIPTIONS_PER_USER,
  PUSH_WATCH_HOURLY_LIMIT,
  pushClickUrl,
  pushDigestClickUrl,
  pushConfigured,
  vapidFingerprint,
  vapidKeyPairValid
} from "../shared/push";
import type { PushKind, PushMessage } from "../shared/queue";

export type PushEnqueueStatus =
  "enqueued" | "suppressed" | "no_subscriptions" | "not_configured" | "failed";

interface PushEnqueueOptions {
  username: string;
  notificationId: number;
  commentId: number;
  storyId: number | null;
  author: string;
  storyTitle: string | null;
  snippet: string | null;
  prefs: Preferences;
  now: number;
  kind?: PushKind;
  digestId?: number;
  count?: number;
  title?: string;
  body?: string;
  pushHourlyLimit?: number;
}

function dayKey(timestamp: number): string {
  return new Date(timestamp * 1000).toISOString().slice(0, 10);
}

function hourKey(timestamp: number): string {
  return new Date(timestamp * 1000).toISOString().slice(0, 13);
}

export async function enqueuePush(
  env: Env,
  options: PushEnqueueOptions
): Promise<PushEnqueueStatus> {
  if (!pushConfigured(env) || !(await vapidKeyPairValid(env))) {
    return "not_configured";
  }

  try {
    const fingerprint = await vapidFingerprint(env);
    if (!fingerprint) {
      return "not_configured";
    }
    const subscriptions = await env.DB.prepare(
      "SELECT id FROM push_subs WHERE username = ? AND disabled_at IS NULL AND vapid_fingerprint = ? ORDER BY id LIMIT ?"
    )
      .bind(options.username, fingerprint, PUSH_MAX_SUBSCRIPTIONS_PER_USER)
      .all<{ id: number }>();
    if (!subscriptions.results?.length) {
      return "no_subscriptions";
    }

    const isWatch = options.kind === "watch";
    const isTopic = options.kind === "topic";
    if (isTopic && !options.digestId) {
      return "failed";
    }

    const hour = hourKey(options.now);
    const capKind = isTopic ? "push_topic_hour" : isWatch ? "push_watch_hour" : "push_hour";
    const capLimit = isTopic
      ? (options.pushHourlyLimit ?? TOPIC.pushHourlyLimit)
      : isWatch
        ? PUSH_WATCH_HOURLY_LIMIT
        : PUSH_HOURLY_LIMIT;
    const cap = await env.DB.prepare(
      `INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed)
       VALUES (?, ?, ?, ?, 1, 0)
       ON CONFLICT(username, kind, scope_id, day) DO UPDATE SET n = n + 1
       RETURNING n`
    )
      .bind(options.username, capKind, hour, dayKey(options.now))
      .first<{ n: number }>();

    if ((cap?.n ?? 0) > capLimit) {
      await env.DB.prepare(
        `UPDATE cap_counters
            SET suppressed = suppressed + 1
          WHERE username = ? AND kind = ? AND scope_id = ? AND day = ?`
      )
        .bind(options.username, capKind, hour, dayKey(options.now))
        .run();
      return "suppressed";
    }

    const body =
      options.body ?? (options.prefs.pushSnippets ? (options.snippet ?? undefined) : undefined);
    const storyContext = options.storyTitle ? ` on ${options.storyTitle.slice(0, 60)}` : "";
    const count = options.count ?? 1;
    const title =
      options.title ??
      (isWatch
        ? `${count} new ${count === 1 ? "comment" : "comments"}${storyContext || " in a watched thread"}`
        : `New reply from ${options.author}${storyContext}`);
    const messages: PushMessage[] = [];

    for (const subscription of subscriptions.results) {
      const url =
        isTopic && options.digestId
          ? await pushDigestClickUrl(env, subscription.id, options.digestId, options.now)
          : await pushClickUrl(
              env,
              subscription.id,
              options.storyId,
              options.commentId,
              options.now
            );
      if (!url) {
        continue;
      }

      messages.push({
        notificationId: options.notificationId,
        username: options.username,
        subscriptionId: subscription.id,
        commentId: options.commentId,
        storyId: options.storyId ?? 0,
        storyTitle: options.storyTitle ?? "",
        title,
        body,
        url,
        tag: isTopic
          ? `t${options.digestId}`
          : `${isWatch ? "w" : "s"}${options.storyId ?? options.notificationId}`,
        createdAt: options.now,
        kind: options.kind ?? "reply",
        ...(isTopic ? { digestId: options.digestId } : {})
      });
    }

    if (messages.length === 0) {
      return "no_subscriptions";
    }

    for (let index = 0; index < messages.length; index += 100) {
      const chunk = messages.slice(index, index + 100);
      await env.PUSH_QUEUE.sendBatch(chunk.map((message) => ({ body: message })));
    }

    return "enqueued";
  } catch (error) {
    log("warn", "push_enqueue_failed", {
      username: options.username,
      notificationId: options.notificationId,
      error: errorMessage(error)
    });
    return "failed";
  }
}

export async function enqueueTestPush(
  env: Env,
  username: string,
  deviceId: string
): Promise<number> {
  if (!pushConfigured(env) || !(await vapidKeyPairValid(env))) {
    return 0;
  }

  const fingerprint = await vapidFingerprint(env);
  if (!fingerprint) {
    return 0;
  }
  const subscriptions = await env.DB.prepare(
    "SELECT id FROM push_subs WHERE username = ? AND device_id = ? AND disabled_at IS NULL AND vapid_fingerprint = ? ORDER BY id LIMIT ?"
  )
    .bind(username, deviceId, fingerprint, PUSH_MAX_SUBSCRIPTIONS_PER_USER)
    .all<{ id: number }>();
  if (!subscriptions.results?.length) {
    return 0;
  }

  const now = Math.floor(Date.now() / 1000);
  const hour = hourKey(now);
  const cap = await env.DB.prepare(
    `INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed)
     VALUES (?, 'push_test_hour', ?, ?, 1, 0)
     ON CONFLICT(username, kind, scope_id, day) DO UPDATE SET n = n + 1
     RETURNING n`
  )
    .bind(username, hour, dayKey(now))
    .first<{ n: number }>();
  if ((cap?.n ?? 0) > 3) {
    return 0;
  }
  const messages: PushMessage[] = subscriptions.results.map((subscription) => ({
    notificationId: 0,
    username,
    subscriptionId: subscription.id,
    commentId: 0,
    storyId: 0,
    storyTitle: "",
    title: "Push test from Hack and Chat",
    body: "Push is working.",
    url: "/notifications",
    tag: "push-test",
    createdAt: now
  }));

  for (let index = 0; index < messages.length; index += 100) {
    const chunk = messages.slice(index, index + 100);
    await env.PUSH_QUEUE.sendBatch(chunk.map((message) => ({ body: message })));
  }
  return messages.length;
}

export async function enqueueSecurityPush(
  env: Env,
  username: string,
  title: string,
  body: string
): Promise<void> {
  if (!pushConfigured(env) || !(await vapidKeyPairValid(env))) {
    return;
  }
  const fingerprint = await vapidFingerprint(env);
  if (!fingerprint) {
    return;
  }
  const subscriptions = await env.DB.prepare(
    "SELECT id FROM push_subs WHERE username = ? AND disabled_at IS NULL AND vapid_fingerprint = ? LIMIT ?"
  )
    .bind(username, fingerprint, PUSH_MAX_SUBSCRIPTIONS_PER_USER)
    .all<{ id: number }>();
  if (!subscriptions.results?.length) {
    return;
  }
  const now = Math.floor(Date.now() / 1000);
  const messages: PushMessage[] = subscriptions.results.map((subscription) => ({
    notificationId: 0,
    username,
    subscriptionId: subscription.id,
    commentId: 0,
    storyId: 0,
    storyTitle: "",
    title,
    body,
    url: "/settings",
    tag: "security",
    createdAt: now
  }));
  for (let index = 0; index < messages.length; index += 100) {
    await env.PUSH_QUEUE.sendBatch(
      messages.slice(index, index + 100).map((message) => ({ body: message }))
    );
  }
}
