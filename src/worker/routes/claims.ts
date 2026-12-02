import { Hono } from "hono";
import { renderSVG } from "uqr";
import { DAILY_LIMITS, RATE_LIMITS } from "../../shared/config";
import { clientIp, consumeDailyLimit, dailyLimitAvailable, verifyTurnstile } from "../abuse";
import type { AppEnv } from "../../shared/env";
import { errorMessage, log } from "../../shared/log";
import {
  RecoveryPendingError,
  backfillClaim,
  checkVerification,
  createClaimWithSession,
  mintPairCode,
  normalizeUsername,
  recoverClaim,
  redeemPairCode,
  startRecovery,
  startVerification,
  validateHnUser
} from "../claims";
import { createSessionCredentials, getSession, issueSession, setSessionCookies } from "../identity";
import { csrfGuard, csrfTokenGuard, privateNoStore } from "../middleware";
import { rateLimit } from "../rate-limit";

export const claims = new Hono<AppEnv>();

claims.use("*", csrfGuard);

function deviceLabel(c: { req: { header: (name: string) => string | undefined } }): string {
  return c.req.header("user-agent")?.slice(0, 120) ?? "unknown device";
}

claims.post("/pair/qr", rateLimit("pair-qr", 60, 60_000), async (c) => {
  const session = await getSession(c);
  if (!session) {
    return c.json({ error: "unauthorized" }, 401);
  }

  const body = await c.req.json<{ data?: unknown }>().catch(() => null);
  if (typeof body?.data !== "string" || body.data.length > 512) {
    return c.json({ error: "invalid_qr_data" }, 400);
  }

  const svg = renderSVG(body.data, { ecc: "M", border: 2 });
  c.header("Cache-Control", "no-store");
  return c.body(svg, 200, { "content-type": "image/svg+xml; charset=utf-8" });
});

claims.post(
  "/claim",
  rateLimit("claim", RATE_LIMITS.claim.limit, RATE_LIMITS.claim.windowMs),
  async (c) => {
    const body = await c.req
      .json<{ username?: unknown; turnstileToken?: unknown }>()
      .catch(() => null);
    const requested = normalizeUsername(body?.username);
    const ip = clientIp(c);

    if (!(await consumeDailyLimit(c.env, `claim:ip:${ip}`, DAILY_LIMITS.claimIp))) {
      return c.json({ error: "rate_limited" }, 429);
    }

    if (!(await verifyTurnstile(c, body?.turnstileToken))) {
      return c.json({ error: "turnstile_failed" }, 403);
    }

    if (!requested) {
      return c.json({ error: "invalid_username" }, 400);
    }

    const user = await validateHnUser(c.env, requested);
    if (!user) {
      return c.json({ error: "unknown_username" }, 404);
    }

    const existingSession = await getSession(c);
    if (existingSession?.username === user.id) {
      return c.json({
        ok: true,
        username: user.id,
        existing: true,
        verified: existingSession.verifiedAt !== null
      });
    }

    const session = await createSessionCredentials(c.env);
    const created = await createClaimWithSession(c.env, user.id, session, deviceLabel(c));

    if (!created) {
      return c.json(
        {
          error: "claim_exists",
          message:
            "This username is already linked. Add an existing device or recover access with the profile proof.",
          recovery: "/recover"
        },
        409
      );
    }

    if (existingSession && existingSession.username !== user.id) {
      await c.env.DB.batch([
        c.env.DB.prepare("DELETE FROM claim_tokens WHERE token_hash = ?").bind(
          existingSession.tokenHash
        ),
        c.env.DB.prepare("DELETE FROM push_subs WHERE username = ? AND device_id = ?").bind(
          existingSession.username,
          existingSession.deviceId
        )
      ]);
    }

    setSessionCookies(c, session);
    c.executionCtx.waitUntil(
      backfillClaim(c.env, user.id, user).catch((error) => {
        log("warn", "claim_backfill_failed", {
          username: user.id,
          error: errorMessage(error)
        });
      })
    );

    let verification: Awaited<ReturnType<typeof startVerification>> | null = null;
    try {
      verification = await startVerification(c.env, user.id, session.deviceId);
    } catch (error) {
      log("warn", "claim_verification_start_failed", {
        username: user.id,
        error: errorMessage(error)
      });
    }

    return c.json({
      ok: true,
      username: user.id,
      verified: false,
      verification,
      backfill: "started"
    });
  }
);

claims.post(
  "/pair",
  rateLimit("pair", RATE_LIMITS.pair.limit, RATE_LIMITS.pair.windowMs),
  async (c) => {
    const body = await c.req
      .json<{
        action?: unknown;
        username?: unknown;
        code?: unknown;
        pairId?: unknown;
        turnstileToken?: unknown;
      }>()
      .catch(() => null);

    const ip = clientIp(c);

    if (!(await consumeDailyLimit(c.env, `pair:ip:${ip}`, DAILY_LIMITS.pairIp))) {
      return c.json({ error: "rate_limited" }, 429);
    }

    if (body?.action === "mint") {
      const session = await getSession(c);
      if (!session) {
        return c.json({ error: "unauthorized" }, 401);
      }

      if (
        !(await consumeDailyLimit(
          c.env,
          `pair:user:${session.username}`,
          DAILY_LIMITS.pairUsername
        ))
      ) {
        return c.json({ error: "rate_limited" }, 429);
      }

      const result = await mintPairCode(c.env, session.username);
      return c.json({ ok: true, ...result });
    }

    const username = normalizeUsername(body?.username);
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    const pairId = typeof body?.pairId === "string" ? body.pairId.trim() : "";
    if (!username || !/^\d{6}$/.test(code) || !pairId) {
      return c.json({ error: "invalid_pairing" }, 400);
    }

    if (!(await verifyTurnstile(c, body?.turnstileToken))) {
      return c.json({ error: "turnstile_failed" }, 403);
    }

    const user = await validateHnUser(c.env, username);
    if (!user) {
      return c.json({ error: "unknown_username" }, 404);
    }

    if (
      !(await dailyLimitAvailable(c.env, `pair:user:${user.id}`, DAILY_LIMITS.pairUsername)) ||
      !(await dailyLimitAvailable(c.env, "pair:global", DAILY_LIMITS.pairGlobal))
    ) {
      return c.json({ error: "rate_limited" }, 429);
    }

    if (!(await redeemPairCode(c.env, user.id, code, pairId))) {
      return c.json({ error: "invalid_pairing" }, 401);
    }

    await Promise.all([
      consumeDailyLimit(c.env, `pair:user:${user.id}`, DAILY_LIMITS.pairUsername),
      consumeDailyLimit(c.env, "pair:global", DAILY_LIMITS.pairGlobal)
    ]);

    await issueSession(c, user.id, deviceLabel(c));
    return c.json({ ok: true, username: user.id });
  }
);

claims.get("/claim/backfill", privateNoStore, async (c) => {
  const session = await getSession(c);
  if (!session) {
    return c.json({ error: "unauthorized" }, 401);
  }

  const [claim, comments, stories] = await Promise.all([
    c.env.DB.prepare("SELECT backfilled_at FROM claims WHERE username = ?")
      .bind(session.username)
      .first<{ backfilled_at: number | null }>(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM claimed_comments WHERE username = ?")
      .bind(session.username)
      .first<{ n: number }>(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM claimed_stories WHERE username = ?")
      .bind(session.username)
      .first<{ n: number }>()
  ]);

  return c.json({
    completed: claim?.backfilled_at !== null && claim?.backfilled_at !== undefined,
    backfilledAt: claim?.backfilled_at ?? null,
    comments: comments?.n ?? 0,
    stories: stories?.n ?? 0
  });
});

claims.post(
  "/recover/start",
  rateLimit("recover", RATE_LIMITS.recover.limit, RATE_LIMITS.recover.windowMs),
  async (c) => {
    const body = await c.req
      .json<{ username?: unknown; turnstileToken?: unknown }>()
      .catch(() => null);
    const username = normalizeUsername(body?.username);
    const ip = clientIp(c);

    if (!(await consumeDailyLimit(c.env, `recover:ip:${ip}`, DAILY_LIMITS.recoverIp))) {
      return c.json({ error: "rate_limited" }, 429);
    }

    if (!(await verifyTurnstile(c, body?.turnstileToken))) {
      return c.json({ error: "turnstile_failed" }, 403);
    }

    if (!username) {
      return c.json({ error: "invalid_username" }, 400);
    }

    const user = await validateHnUser(c.env, username);
    if (!user) {
      return c.json({ error: "unknown_username" }, 404);
    }

    const claim = await c.env.DB.prepare("SELECT username FROM claims WHERE username = ?")
      .bind(user.id)
      .first<{ username: string }>();
    if (!claim) {
      return c.json({ error: "claim_not_found" }, 404);
    }

    if (
      !(await dailyLimitAvailable(c.env, `recover:user:${user.id}`, DAILY_LIMITS.recoverUsername))
    ) {
      return c.json({ error: "rate_limited" }, 429);
    }

    let verification;
    try {
      verification = await startRecovery(c.env, user.id);
    } catch (error) {
      if (error instanceof RecoveryPendingError) {
        return c.json({ error: "recovery_pending" }, 409);
      }
      throw error;
    }
    await consumeDailyLimit(c.env, `recover:user:${user.id}`, DAILY_LIMITS.recoverUsername);
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true, username: user.id, verification });
  }
);

claims.post(
  "/recover/check",
  rateLimit("recover", RATE_LIMITS.recover.limit, RATE_LIMITS.recover.windowMs),
  async (c) => {
    const body = await c.req
      .json<{
        username?: unknown;
        token?: unknown;
        secret?: unknown;
        turnstileToken?: unknown;
      }>()
      .catch(() => null);
    const username = normalizeUsername(body?.username);
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    const clientSecret = typeof body?.secret === "string" ? body.secret : undefined;
    const ip = clientIp(c);

    if (!(await consumeDailyLimit(c.env, `recover:ip:${ip}`, DAILY_LIMITS.recoverIp))) {
      return c.json({ error: "rate_limited" }, 429);
    }

    if (!(await verifyTurnstile(c, body?.turnstileToken))) {
      return c.json({ error: "turnstile_failed" }, 403);
    }

    if (!username || !token) {
      return c.json({ error: "invalid_recovery" }, 400);
    }

    const user = await validateHnUser(c.env, username);
    if (!user) {
      return c.json({ error: "unknown_username" }, 404);
    }

    const result = await recoverClaim(c.env, user.id, token, clientSecret);

    if (result.status === "scheduled") {
      c.header("Cache-Control", "no-store");
      return c.json(
        {
          error: "recovery_scheduled",
          message: "Verified-claim recovery requires a 24-hour cooldown.",
          executeAfter: result.executeAfter
        },
        202
      );
    }

    if (result.status !== "ok") {
      return c.json({ error: "recovery_not_found" }, 401);
    }

    await issueSession(c, user.id, deviceLabel(c));
    return c.json({ ok: true, username: user.id });
  }
);

claims.post("/verify/start", csrfTokenGuard, async (c) => {
  const session = await getSession(c);
  if (!session) {
    return c.json({ error: "unauthorized" }, 401);
  }

  const verification = await startVerification(c.env, session.username, session.deviceId);
  return c.json({ ok: true, verification });
});

claims.post("/verify/check", csrfTokenGuard, async (c) => {
  const session = await getSession(c);
  if (!session) {
    return c.json({ error: "unauthorized" }, 401);
  }

  if (!(await consumeDailyLimit(c.env, `verify:ip:${clientIp(c)}`, DAILY_LIMITS.verifyIp))) {
    return c.json({ error: "rate_limited" }, 429);
  }

  const body = await c.req.json<{ token?: unknown }>().catch(() => null);
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  if (!token) {
    return c.json({ error: "missing_token" }, 400);
  }

  const result = await checkVerification(c.env, session.username, token, session.deviceId);

  if (result === "pending") {
    c.header("Cache-Control", "no-store");
    return c.json({ error: "verification_pending", retryAfter: 15 }, 409);
  }

  if (result !== "ok") {
    return c.json({ error: "verification_not_found" }, 400);
  }

  return c.json({ ok: true, verified: true });
});
