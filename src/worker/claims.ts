import { fetchItem, fetchUser } from "../shared/hn";
import type { HnUser } from "../shared/hn";
import type { Env } from "../shared/env";
import { log } from "../shared/log";
import { enqueueSecurityPush } from "../ticker/push";
import { constantTimeEqual, hashClaimToken, hashPairingCode, randomHex } from "./identity";

const BACKFILL_LIMIT = 200;
const BACKFILL_WAVE = 10;
const VERIFICATION_PROOF_TTL_SECONDS = 60 * 60;
const RECOVERY_PROOF_TTL_SECONDS = 25 * 60 * 60;
const RECOVERY_COOLDOWN_SECONDS = 24 * 60 * 60;
const PAIR_TTL_SECONDS = 5 * 60;
const PAIR_ATTEMPTS = 5;

export function normalizeUsername(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const username = value.trim();
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(username)) {
    return null;
  }
  return username;
}

export async function validateHnUser(env: Env, username: string): Promise<HnUser | null> {
  return fetchUser(env, username);
}

export async function createClaimWithSession(
  env: Env,
  username: string,
  session: { deviceId: string; tokenHash: string },
  label: string
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO claims (username, created_at, notify_since, last_seen_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(username) DO NOTHING`
    ).bind(username, now, now, now),
    env.DB.prepare(
      `INSERT INTO claim_tokens
         (token_hash, username, device_id, label, created_at, last_seen_at)
       SELECT ?, ?, ?, ?, ?, ?
       WHERE changes() > 0`
    ).bind(session.tokenHash, username, session.deviceId, label.slice(0, 120), now, now)
  ]);

  return (results[0]?.meta.changes ?? 0) > 0;
}

export async function backfillClaim(env: Env, username: string, user: HnUser): Promise<void> {
  const ids = (user.submitted ?? []).slice(0, BACKFILL_LIMIT);
  const statements: D1PreparedStatement[] = [];

  for (let index = 0; index < ids.length; index += BACKFILL_WAVE) {
    const wave = ids.slice(index, index + BACKFILL_WAVE);
    const items = await Promise.all(
      wave.map(async (id) => {
        try {
          return await fetchItem(env, id);
        } catch {
          return null;
        }
      })
    );

    for (const item of items) {
      if (!item || item.by !== username) {
        continue;
      }

      if (item.type === "comment") {
        statements.push(
          env.DB.prepare(
            `INSERT INTO claimed_comments (comment_id, username, created_at_i)
             SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)
             ON CONFLICT(comment_id) DO NOTHING`
          ).bind(item.id, username, item.time ?? 0, username)
        );
      } else if (item.type === "story" || item.type === "poll") {
        statements.push(
          env.DB.prepare(
            `INSERT INTO claimed_stories (story_id, username, created_at_i)
             SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)
             ON CONFLICT(story_id) DO NOTHING`
          ).bind(item.id, username, item.time ?? 0, username)
        );
      }
    }

    if (statements.length >= 50) {
      await env.DB.batch(statements.splice(0));
    }
  }

  if (statements.length > 0) {
    await env.DB.batch(statements);
  }

  await env.DB.prepare("UPDATE claims SET backfilled_at = ? WHERE username = ?")
    .bind(Math.floor(Date.now() / 1000), username)
    .run();
}

async function startProof(
  env: Env,
  username: string,
  purpose: "verify" | "recover",
  ttlSeconds: number,
  deviceId: string | null,
  withClientSecret = false
): Promise<{ token: string; text: string; expiresAt: number; secret?: string }> {
  const token = randomHex(24);
  const tokenHash = await hashClaimToken(env, token);
  const secret = withClientSecret ? randomHex(24) : undefined;
  const secretHash = secret ? await hashClaimToken(env, secret) : null;
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + ttlSeconds;

  await env.DB.batch([
    env.DB.prepare("DELETE FROM claim_proofs WHERE username = ? AND purpose = ?").bind(
      username,
      purpose
    ),
    env.DB.prepare(
      `INSERT INTO claim_proofs
         (token_hash, username, purpose, device_id, expires_at, created_at, client_secret_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(tokenHash, username, purpose, deviceId, expiresAt, now, secretHash)
  ]);

  return {
    token,
    text: `hackandchat-verify-${token}`,
    expiresAt,
    ...(secret ? { secret } : {})
  };
}

export async function startVerification(
  env: Env,
  username: string,
  deviceId: string | null = null
): Promise<{ token: string; text: string; expiresAt: number }> {
  return startProof(env, username, "verify", VERIFICATION_PROOF_TTL_SECONDS, deviceId);
}

export type VerificationResult = "ok" | "pending" | "invalid";

export async function checkVerification(
  env: Env,
  username: string,
  token: string,
  deviceId: string
): Promise<VerificationResult> {
  const tokenHash = await hashClaimToken(env, token);
  const now = Math.floor(Date.now() / 1000);
  const proof = await env.DB.prepare(
    `SELECT username, purpose, device_id, expires_at, used_at, client_secret_hash
       FROM claim_proofs
      WHERE token_hash = ?`
  )
    .bind(tokenHash)
    .first<{
      username: string;
      purpose: string;
      device_id: string | null;
      expires_at: number;
      used_at: number | null;
      client_secret_hash: string | null;
    }>();

  if (
    !proof ||
    proof.username !== username ||
    proof.purpose !== "verify" ||
    proof.device_id !== deviceId ||
    proof.used_at ||
    proof.expires_at <= now
  ) {
    return "invalid";
  }

  const user = await validateHnUser(env, username);
  if (!user?.about?.includes(`hackandchat-verify-${token}`)) {
    return "pending";
  }

  await env.DB.batch([
    env.DB.prepare("UPDATE claim_proofs SET used_at = ? WHERE token_hash = ?").bind(now, tokenHash),
    env.DB.prepare("UPDATE claims SET verified_at = ? WHERE username = ?").bind(now, username)
  ]);

  return "ok";
}

export class RecoveryPendingError extends Error {}

export async function startRecovery(
  env: Env,
  username: string
): Promise<{ token: string; text: string; expiresAt: number; secret: string }> {
  const now = Math.floor(Date.now() / 1000);
  const pending = await env.DB.prepare(
    "SELECT username FROM claim_recoveries WHERE username = ? AND execute_after > ?"
  )
    .bind(username, now)
    .first<{ username: string }>();
  if (pending) {
    throw new RecoveryPendingError();
  }
  return startProof(env, username, "recover", RECOVERY_PROOF_TTL_SECONDS, null, true) as Promise<{
    token: string;
    text: string;
    expiresAt: number;
    secret: string;
  }>;
}

export interface RecoveryResult {
  status: "ok" | "scheduled" | "invalid";
  executeAfter?: number;
}

export async function recoverClaim(
  env: Env,
  username: string,
  token: string,
  clientSecret?: string
): Promise<RecoveryResult> {
  const tokenHash = await hashClaimToken(env, token);
  const now = Math.floor(Date.now() / 1000);
  const proof = await env.DB.prepare(
    `SELECT username, purpose, device_id, expires_at, used_at, client_secret_hash
       FROM claim_proofs
      WHERE token_hash = ?`
  )
    .bind(tokenHash)
    .first<{
      username: string;
      purpose: string;
      device_id: string | null;
      expires_at: number;
      used_at: number | null;
      client_secret_hash: string | null;
    }>();

  if (
    !proof ||
    proof.username !== username ||
    proof.purpose !== "recover" ||
    proof.device_id !== null ||
    proof.used_at ||
    proof.expires_at <= now ||
    !proof.client_secret_hash ||
    !clientSecret ||
    (await hashClaimToken(env, clientSecret)) !== proof.client_secret_hash
  ) {
    return { status: "invalid" };
  }

  const user = await validateHnUser(env, username);
  if (!user?.about?.includes(`hackandchat-verify-${token}`)) {
    return { status: "invalid" };
  }

  const claim = await env.DB.prepare("SELECT verified_at FROM claims WHERE username = ?")
    .bind(username)
    .first<{ verified_at: number | null }>();

  if (!claim) {
    return { status: "invalid" };
  }

  if (claim.verified_at !== null) {
    const recovery = await env.DB.prepare(
      "SELECT execute_after, proof_hash FROM claim_recoveries WHERE username = ?"
    )
      .bind(username)
      .first<{ execute_after: number; proof_hash: string }>();

    if (!recovery || recovery.proof_hash !== tokenHash) {
      const executeAfter = now + RECOVERY_COOLDOWN_SECONDS;
      await env.DB.prepare(
        `INSERT INTO claim_recoveries (username, requested_at, execute_after, proof_hash)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(username) DO UPDATE SET
           requested_at = excluded.requested_at,
           execute_after = excluded.execute_after,
           proof_hash = excluded.proof_hash`
      )
        .bind(username, now, executeAfter, tokenHash)
        .run();
      log("warn", "verified_claim_recovery_scheduled", { username, executeAfter });
      await env.DB.prepare(
        "INSERT INTO security_alerts (username, kind, created_at) VALUES (?, 'recovery_requested', ?)"
      )
        .bind(username, now)
        .run();
      await enqueueSecurityPush(
        env,
        username,
        "Recovery requested",
        "A verified username recovery was scheduled."
      );
      return { status: "scheduled", executeAfter };
    }

    if (now < recovery.execute_after) {
      return { status: "scheduled", executeAfter: recovery.execute_after };
    }
  }

  const claimCondition =
    claim.verified_at === null
      ? "AND EXISTS (SELECT 1 FROM claims WHERE username = ? AND verified_at IS NULL)"
      : "AND EXISTS (SELECT 1 FROM claims WHERE username = ? AND verified_at IS NOT NULL)";
  const recoveryCondition =
    claim.verified_at === null
      ? ""
      : "AND EXISTS (SELECT 1 FROM claim_recoveries WHERE username = ? AND proof_hash = ? AND execute_after <= ?)";
  const proofCondition = `AND EXISTS (
    SELECT 1 FROM claim_proofs WHERE token_hash = ? AND used_at = ?
  )`;

  const proofMarker =
    now * 1_000_000 + ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % 1_000_000);
  const proofBindings: (string | number)[] = [proofMarker, tokenHash, now, username];
  if (claim.verified_at !== null) {
    proofBindings.push(username, tokenHash, now);
  }

  const proofUpdate = env.DB.prepare(
    `UPDATE claim_proofs
        SET used_at = ?
      WHERE token_hash = ?
        AND purpose = 'recover'
        AND device_id IS NULL
        AND used_at IS NULL
        AND expires_at > ?
        ${claimCondition}
        ${recoveryCondition}`
  ).bind(...proofBindings);

  await env.DB.prepare(
    "INSERT INTO security_alerts (username, kind, created_at) VALUES (?, 'recovery_completed', ?)"
  )
    .bind(username, now)
    .run();

  const results = await env.DB.batch([
    proofUpdate,
    env.DB.prepare(`DELETE FROM claim_recoveries WHERE username = ? ${proofCondition}`).bind(
      username,
      tokenHash,
      proofMarker
    ),
    env.DB.prepare(
      `UPDATE claims
          SET notify_since = ?, prefs_json = '{}', last_seen_at = ?
        WHERE username = ? ${proofCondition}`
    ).bind(now, now, username, tokenHash, proofMarker),
    env.DB.prepare(`DELETE FROM claim_tokens WHERE username = ? ${proofCondition}`).bind(
      username,
      tokenHash,
      proofMarker
    ),
    env.DB.prepare(
      `DELETE FROM push_clicks WHERE subscription_id IN (SELECT id FROM push_subs WHERE username = ?) ${proofCondition}`
    ).bind(username, tokenHash, proofMarker),
    env.DB.prepare(`DELETE FROM push_subs WHERE username = ? ${proofCondition}`).bind(
      username,
      tokenHash,
      proofMarker
    ),
    env.DB.prepare(`DELETE FROM pair_codes WHERE username = ? ${proofCondition}`).bind(
      username,
      tokenHash,
      proofMarker
    ),
    env.DB.prepare(
      `UPDATE notifications SET read_at = NULL, dismissed_at = NULL WHERE username = ? ${proofCondition}`
    ).bind(username, tokenHash, proofMarker)
  ]);

  if ((results[0]?.meta.changes ?? 0) === 0) {
    return { status: "invalid" };
  }

  return { status: "ok" };
}

export async function mintPairCode(
  env: Env,
  username: string
): Promise<{ code: string; pairId: string; expiresAt: number }> {
  const value = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
  const code = String(value % 1_000_000).padStart(6, "0");
  const pairId = randomHex(16);
  const codeHmac = await hashPairingCode(env, username, code);
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + PAIR_TTL_SECONDS;

  await env.DB.prepare(
    `INSERT INTO pair_codes (username, code_hmac, pair_id, expires_at, attempts)
     VALUES (?, ?, ?, ?, 0)
     ON CONFLICT(username) DO UPDATE SET
       code_hmac = excluded.code_hmac,
       pair_id = excluded.pair_id,
       expires_at = excluded.expires_at,
       attempts = 0`
  )
    .bind(username, codeHmac, pairId, expiresAt)
    .run();

  return { code, pairId, expiresAt };
}

export async function redeemPairCode(
  env: Env,
  username: string,
  code: string,
  pairId: string
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    "SELECT code_hmac, pair_id, expires_at, attempts FROM pair_codes WHERE username = ?"
  )
    .bind(username)
    .first<{
      code_hmac: string;
      pair_id: string | null;
      expires_at: number;
      attempts: number;
    }>();

  if (!row || row.expires_at <= now || row.attempts >= PAIR_ATTEMPTS) {
    await env.DB.prepare("DELETE FROM pair_codes WHERE username = ?").bind(username).run();
    return false;
  }

  if (!row.pair_id || !constantTimeEqual(pairId, row.pair_id)) {
    return false;
  }

  const expected = await hashPairingCode(env, username, code);
  if (!constantTimeEqual(expected, row.code_hmac)) {
    const nextAttempts = row.attempts + 1;
    if (nextAttempts >= PAIR_ATTEMPTS) {
      await env.DB.prepare("DELETE FROM pair_codes WHERE username = ?").bind(username).run();
    } else {
      await env.DB.prepare("UPDATE pair_codes SET attempts = ? WHERE username = ?")
        .bind(nextAttempts, username)
        .run();
    }
    return false;
  }

  const deleted = await env.DB.prepare(
    "DELETE FROM pair_codes WHERE username = ? AND pair_id = ? AND code_hmac = ?"
  )
    .bind(username, pairId, row.code_hmac)
    .run();

  return (deleted.meta.changes ?? 0) > 0;
}
