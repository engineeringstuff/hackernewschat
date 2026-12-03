import { buildPushPayload } from "@block65/webcrypto-web-push";
import type { Env } from "../shared/env";
import { alert } from "../shared/alert";
import { errorMessage, log } from "../shared/log";
import {
  pushConfigured,
  vapidKeyPairValid,
  validatePushEndpoint,
  validatePushKeys,
  vapidFingerprint
} from "../shared/push";
import type { PushMessage } from "../shared/queue";
import { suppressTopicPush, topicPushIsCurrent } from "./topics/push";

interface StoredSubscription {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  disabled_at: number | null;
  vapid_fingerprint: string | null;
}

const MAX_ATTEMPTS = 10;
const MAX_CONCURRENCY = 5;
const BATCH_DEADLINE_MS = 20_000;
const RETRY_DELAY_SECONDS = 300;
const NOT_FOUND_RETRY_SECONDS = 2 * 60 * 60;
const FETCH_TIMEOUT_MS = 10_000;

async function loadSubscription(
  env: Env,
  message: PushMessage
): Promise<StoredSubscription | null> {
  return env.DB.prepare(
    "SELECT id, endpoint, p256dh, auth, disabled_at, vapid_fingerprint FROM push_subs WHERE id = ? AND username = ?"
  )
    .bind(message.subscriptionId, message.username)
    .first<StoredSubscription>();
}

async function disableSubscription(env: Env, id: number): Promise<void> {
  await env.DB.prepare("UPDATE push_subs SET disabled_at = ? WHERE id = ?")
    .bind(Math.floor(Date.now() / 1000), id)
    .run();
}

async function deleteSubscription(env: Env, id: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM push_clicks WHERE subscription_id = ?").bind(id),
    env.DB.prepare("DELETE FROM push_subs WHERE id = ?").bind(id)
  ]);
}

async function recordPushDlq(env: Env, message: PushMessage, reason: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO push_dlq
       (subscription_id, username, notification_id, comment_id, payload, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      message.subscriptionId,
      message.username,
      message.notificationId,
      message.commentId,
      JSON.stringify(message),
      reason,
      Math.floor(Date.now() / 1000)
    )
    .run();
}

export function pushPayloadData(body: PushMessage): Record<string, string | number> {
  const data: Record<string, string | number> = {
    title: body.title,
    body: body.body ?? "",
    tag: body.tag,
    url: body.url
  };
  if (body.kind) {
    data.kind = body.kind;
  }
  if (body.digestId !== undefined) {
    data.digestId = body.digestId;
  }
  return data;
}

function retryAfterSeconds(response: Response): number {
  const raw = response.headers.get("retry-after");
  const seconds = raw ? Number(raw) : NaN;
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(Math.max(Math.floor(seconds), 30), 3600)
    : RETRY_DELAY_SECONDS;
}

async function processMessage(
  message: Message<PushMessage>,
  env: Env,
  vapidFingerprintValue: string
): Promise<void> {
  const body = message.body;
  const attempts = message.attempts ?? 1;

  try {
    const subscription = await loadSubscription(env, body);
    if (!subscription || subscription.disabled_at !== null) {
      message.ack();
      return;
    }

    const testDelay = Number(env.PUSH_TEST_DELAY_MS);
    if (Number.isFinite(testDelay) && testDelay > 0) {
      await new Promise((resolve) => setTimeout(resolve, testDelay));
    }

    // Re-check immediately before any provider request so purge/revoke wins.
    const live = await env.DB.prepare("SELECT id FROM push_subs WHERE id = ? AND username = ?")
      .bind(subscription.id, body.username)
      .first<{ id: number }>();
    if (!live) {
      message.ack();
      return;
    }

    if (body.kind === "topic" && body.digestId !== undefined) {
      if (!(await topicPushIsCurrent(env, body.username, body.digestId))) {
        await suppressTopicPush(env, body.username, body.digestId);
        message.ack();
        return;
      }
    }

    if (subscription.vapid_fingerprint !== vapidFingerprintValue) {
      await disableSubscription(env, subscription.id);
      await alert(env, "push_vapid_rotated", { subscriptionId: subscription.id });
      message.ack();
      return;
    }

    if (!validatePushEndpoint(subscription.endpoint)) {
      await disableSubscription(env, subscription.id);
      await alert(env, "push_invalid_endpoint", { subscriptionId: subscription.id });
      message.ack();
      return;
    }

    if (!validatePushKeys(subscription.p256dh, subscription.auth)) {
      await disableSubscription(env, subscription.id);
      await alert(env, "push_invalid_keys", { subscriptionId: subscription.id });
      message.ack();
      return;
    }

    const data = pushPayloadData(body);

    const payload = await buildPushPayload(
      {
        data,
        options: {
          ttl: 86_400,
          urgency: "normal"
        }
      },
      {
        endpoint: subscription.endpoint,
        expirationTime: null,
        keys: {
          p256dh: subscription.p256dh,
          auth: subscription.auth
        }
      },
      {
        subject: env.VAPID_SUBJECT,
        publicKey: env.VAPID_PUBLIC_KEY,
        privateKey: env.VAPID_PRIVATE_KEY
      }
    );

    const response = await fetch(subscription.endpoint, {
      method: "POST",
      headers: payload.headers,
      body: payload.body,
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });

    if (response.body) {
      await response.body.cancel();
    }

    if (response.ok) {
      await env.DB.prepare("UPDATE push_subs SET disabled_at = NULL WHERE id = ?")
        .bind(subscription.id)
        .run();
      message.ack();
      return;
    }

    if (response.status === 410) {
      await deleteSubscription(env, subscription.id);
      message.ack();
      return;
    }

    if (response.status === 404) {
      if (attempts >= MAX_ATTEMPTS) {
        await disableSubscription(env, subscription.id);
        await recordPushDlq(env, body, "not_found");
        await alert(env, "push_subscription_disabled", {
          notificationId: body.notificationId,
          subscriptionId: subscription.id,
          reason: "not_found"
        });
        message.ack();
      } else {
        message.retry({ delaySeconds: NOT_FOUND_RETRY_SECONDS });
      }
      return;
    }

    if (response.status === 413) {
      await recordPushDlq(env, body, "payload_rejected");
      await alert(env, "push_payload_rejected", {
        notificationId: body.notificationId,
        subscriptionId: subscription.id
      });
      message.ack();
      return;
    }

    if (response.status === 400 || response.status === 401 || response.status === 403) {
      await alert(env, "push_auth_or_payload_rejected", {
        notificationId: body.notificationId,
        subscriptionId: subscription.id,
        status: response.status
      });
      if (attempts >= MAX_ATTEMPTS) {
        await recordPushDlq(env, body, `status_${response.status}`);
        await alert(env, "push_delivery_failed", {
          notificationId: body.notificationId,
          subscriptionId: subscription.id,
          status: response.status
        });
        message.ack();
      } else {
        message.retry({ delaySeconds: RETRY_DELAY_SECONDS });
      }
      return;
    }

    if (response.status === 429) {
      message.retry({ delaySeconds: retryAfterSeconds(response) });
      return;
    }

    throw new Error(`push_endpoint_status_${response.status}`);
  } catch (error) {
    log("warn", "push_delivery_failed", {
      notificationId: body.notificationId,
      subscriptionId: body.subscriptionId,
      attempts,
      error: errorMessage(error)
    });

    if (attempts >= MAX_ATTEMPTS) {
      await recordPushDlq(env, body, "delivery_error");
      await alert(env, "push_delivery_failed", {
        notificationId: body.notificationId,
        subscriptionId: body.subscriptionId,
        error: errorMessage(error)
      });
      message.ack();
    } else {
      message.retry({ delaySeconds: RETRY_DELAY_SECONDS });
    }
  }
}

export async function handleQueue(
  batch: MessageBatch<PushMessage>,
  env: Env,
  _ctx: ExecutionContext
): Promise<void> {
  const configured = pushConfigured(env) && (await vapidKeyPairValid(env));
  const fingerprint = configured ? await vapidFingerprint(env) : null;
  if (!configured || !fingerprint) {
    log("error", "push_configuration_invalid");
    await alert(env, "push_configuration_invalid", {});
    for (const message of batch.messages) {
      message.retry({ delaySeconds: RETRY_DELAY_SECONDS });
    }
    return;
  }

  let next = 0;
  const deadline = Date.now() + BATCH_DEADLINE_MS;
  const worker = async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= batch.messages.length) {
        return;
      }

      const message = batch.messages[index];
      if (!message) {
        continue;
      }
      if (Date.now() > deadline) {
        message.retry({ delaySeconds: 30 });
        continue;
      }

      await processMessage(message, env, fingerprint);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENCY, batch.messages.length) }, () => worker())
  );
}
