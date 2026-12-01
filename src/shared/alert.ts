import type { Env } from "./env";
import { errorMessage, log } from "./log";

const ALERT_COOLDOWN_SECONDS = 5 * 60;
const ALERT_TIMEOUT_MS = 5_000;

async function shouldSend(env: Env, event: string, now: number): Promise<boolean> {
  try {
    const key = `alert:${event}`;
    const row = await env.DB.prepare("SELECT value FROM cursor WHERE name = ?")
      .bind(key)
      .first<{ value: number }>();
    if (row && now - row.value < ALERT_COOLDOWN_SECONDS) {
      return false;
    }

    await env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    )
      .bind(key, now)
      .run();
    return true;
  } catch {
    return true;
  }
}

export async function alert(
  env: Env,
  event: string,
  data: Record<string, unknown> = {}
): Promise<void> {
  log("error", event, data);

  const webhook = env.ALERT_WEBHOOK_URL;
  const emailToken = env.POSTMARK_TOKEN;
  const emailTo = env.ALERT_EMAIL_TO;
  const emailFrom = env.ALERT_EMAIL_FROM;
  const useEmail = Boolean(emailToken && emailTo && emailFrom);
  if (!useEmail && !webhook) {
    return;
  }

  if (!(await shouldSend(env, event, Math.floor(Date.now() / 1000)))) {
    return;
  }

  const body = {
    event,
    environment: env.ENVIRONMENT,
    at: new Date().toISOString(),
    ...data
  };

  if (useEmail) {
    try {
      const response = await fetch("https://api.postmarkapp.com/email", {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-postmark-server-token": emailToken as string
        },
        signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
        body: JSON.stringify({
          From: emailFrom,
          To: emailTo,
          Subject: `[Hack and Chat ${env.ENVIRONMENT}] ${event}`,
          TextBody: JSON.stringify(body, null, 2),
          MessageStream: env.POSTMARK_MESSAGE_STREAM || "outbound"
        })
      });
      if (!response.ok) {
        log("error", "alert_email_failed", {
          status: response.status,
          error: (await response.text()).slice(0, 500)
        });
      }
    } catch (error) {
      log("error", "alert_email_failed", { error: errorMessage(error) });
    }
    return;
  }

  try {
    await fetch(webhook as string, {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
      body: JSON.stringify(body)
    });
  } catch (error) {
    log("error", "alert_webhook_failed", { error: errorMessage(error) });
  }
}
