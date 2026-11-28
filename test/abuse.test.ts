import { afterEach, describe, expect, it, vi } from "vitest";
import type { Context } from "hono";
import type { AppEnv, Env } from "../src/shared/env";
import { verifyTurnstile } from "../src/worker/abuse";

function context(
  env: Partial<Pick<Env, "TURNSTILE_SITE_KEY" | "TURNSTILE_SECRET_KEY">>
): Context<AppEnv> {
  return {
    env,
    req: {
      header: (name: string) => (name === "cf-connecting-ip" ? "203.0.113.9" : undefined)
    }
  } as unknown as Context<AppEnv>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("verifyTurnstile", () => {
  it("allows requests when Turnstile is not configured", async () => {
    await expect(verifyTurnstile(context({}), undefined)).resolves.toBe(true);
  });

  it("fails closed when only one Turnstile key is configured", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      return new Response(JSON.stringify({ success: true }));
    });

    await expect(verifyTurnstile(context({ TURNSTILE_SITE_KEY: "site" }), "token")).resolves.toBe(
      false
    );
    await expect(
      verifyTurnstile(context({ TURNSTILE_SECRET_KEY: "secret" }), "token")
    ).resolves.toBe(false);
    expect(calls).toBe(0);
  });

  it("verifies a token through siteverify", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({ success: true }), {
          headers: { "content-type": "application/json" }
        })
    );

    await expect(
      verifyTurnstile(
        context({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" }),
        "token"
      )
    ).resolves.toBe(true);
  });

  it("rejects a failed siteverify response", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({ success: false }), {
          headers: { "content-type": "application/json" }
        })
    );

    await expect(
      verifyTurnstile(
        context({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" }),
        "token"
      )
    ).resolves.toBe(false);
  });

  it("rejects a missing token when configured", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      return new Response(JSON.stringify({ success: true }));
    });

    await expect(
      verifyTurnstile(context({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" }), "")
    ).resolves.toBe(false);
    expect(calls).toBe(0);
  });
});
