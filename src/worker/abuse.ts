import type { Context } from "hono";
import type { AppEnv, Env } from "../shared/env";
import { errorMessage, log } from "../shared/log";

export function clientIp(c: Context<AppEnv>): string {
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  return c.req.header("cf-connecting-ip") ?? forwarded ?? "unknown";
}

function dayKey(now: number): string {
  return new Date(now * 1000).toISOString().slice(0, 10);
}

export async function dailyLimitAvailable(
  env: Env,
  key: string,
  limit: number,
  now = Math.floor(Date.now() / 1000)
): Promise<boolean> {
  const row = await env.DB.prepare("SELECT n FROM rate_events WHERE key = ? AND day = ?")
    .bind(key, dayKey(now))
    .first<{ n: number }>();
  return (row?.n ?? 0) < limit;
}

export async function consumeDailyLimit(
  env: Env,
  key: string,
  limit: number,
  now = Math.floor(Date.now() / 1000)
): Promise<boolean> {
  const day = dayKey(now);
  const row = await env.DB.prepare(
    `INSERT INTO rate_events (key, day, n)
     VALUES (?, ?, 1)
     ON CONFLICT(key, day) DO UPDATE SET n = n + 1 WHERE n < ?
     RETURNING n`
  )
    .bind(key, day, limit)
    .first<{ n: number }>();

  return row !== null;
}

export async function verifyTurnstile(c: Context<AppEnv>, token: unknown): Promise<boolean> {
  const secret = c.env.TURNSTILE_SECRET_KEY;
  const siteKey = c.env.TURNSTILE_SITE_KEY;

  if (!secret && !siteKey) {
    return true;
  }

  if (!secret || !siteKey) {
    log("error", "turnstile_misconfigured", {
      hasSecret: Boolean(secret),
      hasSiteKey: Boolean(siteKey)
    });
    return false;
  }

  if (typeof token !== "string" || !token.trim()) {
    return false;
  }

  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    signal: AbortSignal.timeout(5_000),
    body: new URLSearchParams({
      secret,
      response: token,
      remoteip: clientIp(c)
    })
  }).catch((error) => {
    log("warn", "turnstile_verify_failed", { error: errorMessage(error) });
    return null;
  });

  if (!response?.ok) {
    return false;
  }

  const result = (await response.json()) as {
    success?: boolean;
    "error-codes"?: string[];
  };
  if (result.success !== true) {
    log("warn", "turnstile_rejected", { errorCodes: result["error-codes"] ?? [] });
    return false;
  }
  return true;
}
