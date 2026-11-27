import { beforeEach, describe, expect, it } from "vitest";
import { consumeRateLimit, rateLimitBucketCount, resetRateLimits } from "../src/worker/rate-limit";

beforeEach(() => {
  resetRateLimits();
});

describe("consumeRateLimit", () => {
  it("allows up to the limit and reports retry-after", () => {
    const now = 1_000_000;

    expect(consumeRateLimit("ip", 3, 60_000, now)).toMatchObject({
      allowed: true,
      remaining: 2
    });
    expect(consumeRateLimit("ip", 3, 60_000, now + 1)).toMatchObject({
      allowed: true,
      remaining: 1
    });
    expect(consumeRateLimit("ip", 3, 60_000, now + 2)).toMatchObject({
      allowed: true,
      remaining: 0
    });

    const denied = consumeRateLimit("ip", 3, 60_000, now + 3);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfter).toBeGreaterThan(0);
  });

  it("refills after the window", () => {
    expect(consumeRateLimit("ip", 1, 60_000, 1_000_000).allowed).toBe(true);
    expect(consumeRateLimit("ip", 1, 60_000, 1_000_001).allowed).toBe(false);
    expect(consumeRateLimit("ip", 1, 60_000, 1_060_001).allowed).toBe(true);
  });

  it("bounds retained buckets", () => {
    for (let index = 0; index < 5_001; index += 1) {
      consumeRateLimit(`key-${index}`, 1, 60_000, 1_000_000);
    }

    expect(rateLimitBucketCount()).toBeLessThanOrEqual(5_000);
  });

  it("sweeps expired buckets periodically", () => {
    consumeRateLimit("old", 1, 60_000, 1_000_000);
    consumeRateLimit("new", 1, 60_000, 1_100_000);

    expect(rateLimitBucketCount()).toBe(1);
  });

  it("keeps keys independent", () => {
    expect(consumeRateLimit("a", 1, 60_000).allowed).toBe(true);
    expect(consumeRateLimit("b", 1, 60_000).allowed).toBe(true);
    expect(consumeRateLimit("a", 1, 60_000).allowed).toBe(false);
  });
});
