import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../shared/env";
import { log } from "../shared/log";
import { renderRateLimitedPage } from "./render";

const MAX_BUCKETS = 5_000;
const SWEEP_INTERVAL_MS = 30_000;
const buckets = new Map<string, number[]>();
let nextSweepAt = 0;

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfter: number;
}

function sweepExpired(now: number, cutoff: number): void {
  if (now < nextSweepAt) {
    return;
  }

  nextSweepAt = now + SWEEP_INTERVAL_MS;
  for (const [key, timestamps] of buckets) {
    const last = timestamps[timestamps.length - 1];
    if (last === undefined || last <= cutoff) {
      buckets.delete(key);
    }
  }
}

function enforceBucketLimit(): void {
  if (buckets.size <= MAX_BUCKETS) {
    return;
  }

  for (const key of buckets.keys()) {
    buckets.delete(key);
    if (buckets.size <= MAX_BUCKETS) {
      break;
    }
  }
}

export function consumeRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now()
): RateLimitResult {
  const cutoff = now - windowMs;
  sweepExpired(now, cutoff);
  const hits = (buckets.get(key) ?? []).filter((timestamp) => timestamp > cutoff);

  if (hits.length >= limit) {
    const oldest = hits[0] ?? now;
    const retryAfter = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    buckets.set(key, hits);
    return {
      allowed: false,
      remaining: 0,
      retryAfter
    };
  }

  hits.push(now);
  buckets.set(key, hits);
  enforceBucketLimit();

  return {
    allowed: true,
    remaining: Math.max(0, limit - hits.length),
    retryAfter: 0
  };
}

export function resetRateLimits(): void {
  buckets.clear();
  nextSweepAt = 0;
}

export function rateLimitBucketCount(): number {
  return buckets.size;
}

function rateLimitBinding(env: AppEnv["Bindings"], name: string): RateLimit | undefined {
  switch (name) {
    case "item":
      return env.ITEM_RATE_LIMITER;
    case "comments":
      return env.COMMENTS_RATE_LIMITER;
    case "meta":
      return env.META_RATE_LIMITER;
    case "waitlist":
      return env.WAITLIST_RATE_LIMITER;
    default:
      return undefined;
  }
}

export function rateLimit(
  name: string,
  limit: number,
  windowMs: number
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    const ip = c.req.header("cf-connecting-ip") ?? forwarded ?? "unknown";
    const binding = rateLimitBinding(c.env, name);
    let bindingAllowed = true;

    if (binding) {
      try {
        const { success } = await binding.limit({ key: `${name}:${ip}` });
        bindingAllowed = success;
      } catch {
        // Fall back to the in-isolate bucket if the binding is unavailable.
      }
    }

    const result = consumeRateLimit(`${name}:${ip}`, limit, windowMs);

    c.header("X-RateLimit-Limit", String(limit));
    c.header("X-RateLimit-Remaining", String(result.remaining));
    c.header("X-RateLimit-Source", binding ? "binding+memory" : "memory");

    if (!result.allowed || !bindingAllowed) {
      const retryAfter = result.allowed ? Math.ceil(windowMs / 1000) : result.retryAfter;
      c.header("Retry-After", String(retryAfter));
      c.header("Cache-Control", "no-store");
      log("warn", "rate_limited", {
        route: name,
        retryAfter
      });

      if (c.req.path.startsWith("/api/")) {
        return c.json(
          {
            error: "rate_limited",
            retryAfter
          },
          429
        );
      }

      return c.html(renderRateLimitedPage(retryAfter), 429);
    }

    await next();
  };
}
