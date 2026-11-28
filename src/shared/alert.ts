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
  if (!webhook) {
    return;
  }

  if (!(await shouldSend(env, event, Math.floor(Date.now() / 1000)))) {
    return;
  }

  try {
    await fetch(webhook, {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
      body: JSON.stringify({
        event,
        environment: env.ENVIRONMENT,
        at: new Date().toISOString(),
        ...data
      })
    });
  } catch (error) {
    log("error", "alert_webhook_failed", { error: errorMessage(error) });
  }
}
