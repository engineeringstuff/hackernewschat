import { getCookie, setCookie } from "hono/cookie";
import type { Context } from "hono";
import type { AppEnv, Env } from "../shared/env";
import { parsePreferences } from "../shared/prefs";
import type { Preferences } from "../shared/prefs";

export interface Session {
  username: string;
  deviceId: string;
  verifiedAt: number | null;
  notifySince: number;
  prefs: Preferences;
  tokenHash: string;
  csrf: string;
}

export function claimCookieName(env: Env): string {
  return env.ENVIRONMENT === "development" ? "claim" : "__Host-claim";
}

export function csrfCookieName(env: Env): string {
  return env.ENVIRONMENT === "development" ? "csrf" : "__Host-csrf";
}

export function randomHex(bytes = 32): string {
  const values = crypto.getRandomValues(new Uint8Array(bytes));
  return [...values].map((value) => value.toString(16).padStart(2, "0")).join("");
}

async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function secret(env: Env, name: "TOKEN_HMAC_SECRET" | "PAIRING_HMAC_SECRET"): string {
  const value = env[name];
  if (!value) {
    throw new Error(`${name} is not configured`);
  }
  return value;
}

export async function hashClaimToken(env: Env, token: string): Promise<string> {
  return hmacHex(secret(env, "TOKEN_HMAC_SECRET"), token);
}

export async function hashPairingCode(env: Env, username: string, code: string): Promise<string> {
  return hmacHex(secret(env, "PAIRING_HMAC_SECRET"), `${username}:${code}`);
}

export function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false;
  }

  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function cookieOptions(env: Env, httpOnly: boolean) {
  return {
    httpOnly,
    secure: env.ENVIRONMENT !== "development",
    sameSite: "Lax" as const,
    path: "/",
    maxAge: 180 * 24 * 60 * 60
  };
}

export async function getSession(c: Context<AppEnv>): Promise<Session | null> {
  const raw = getCookie(c, claimCookieName(c.env));
  if (!raw) {
    return null;
  }

  let tokenHash: string;
  try {
    tokenHash = await hashClaimToken(c.env, raw);
  } catch {
    return null;
  }

  const row = await c.env.DB.prepare(
    `SELECT t.username, t.device_id, t.created_at, t.last_seen_at,
            cl.verified_at, cl.notify_since, cl.prefs_json, cl.last_seen_at AS claim_last_seen
       FROM claim_tokens t
       JOIN claims cl ON cl.username = t.username
      WHERE t.token_hash = ?`
  )
    .bind(tokenHash)
    .first<{
      username: string;
      device_id: string;
      created_at: number;
      last_seen_at: number | null;
      verified_at: number | null;
      notify_since: number;
      prefs_json: string;
      claim_last_seen: number | null;
    }>();

  if (!row) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);
  const lastSeen = row.last_seen_at ?? row.created_at;
  const idleLimit = row.verified_at ? 180 * 24 * 60 * 60 : 30 * 24 * 60 * 60;

  if (now - lastSeen > idleLimit) {
    await c.env.DB.prepare("DELETE FROM claim_tokens WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }

  if (
    !row.last_seen_at ||
    now - row.last_seen_at > 86_400 ||
    !row.claim_last_seen ||
    now - row.claim_last_seen > 86_400
  ) {
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE claim_tokens SET last_seen_at = ? WHERE token_hash = ?").bind(
        now,
        tokenHash
      ),
      c.env.DB.prepare("UPDATE claims SET last_seen_at = ? WHERE username = ?").bind(
        now,
        row.username
      )
    ]);
  }

  const csrf = getCookie(c, csrfCookieName(c.env)) || randomHex(16);
  setCookie(c, claimCookieName(c.env), raw, cookieOptions(c.env, true));
  setCookie(c, csrfCookieName(c.env), csrf, cookieOptions(c.env, false));

  return {
    username: row.username,
    deviceId: row.device_id,
    verifiedAt: row.verified_at,
    notifySince: row.notify_since,
    prefs: parsePreferences(row.prefs_json),
    tokenHash,
    csrf
  };
}

export interface IssuedSession {
  token: string;
  csrf: string;
  deviceId: string;
  tokenHash: string;
}

export async function createSessionCredentials(env: Env): Promise<IssuedSession> {
  const token = randomHex(32);
  const csrf = randomHex(16);
  const deviceId = crypto.randomUUID();
  const tokenHash = await hashClaimToken(env, token);

  return { token, csrf, deviceId, tokenHash };
}

export function setSessionCookies(c: Context<AppEnv>, session: IssuedSession): void {
  setCookie(c, claimCookieName(c.env), session.token, cookieOptions(c.env, true));
  setCookie(c, csrfCookieName(c.env), session.csrf, cookieOptions(c.env, false));
}

export async function insertSessionToken(
  env: Env,
  username: string,
  session: IssuedSession,
  label: string
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO claim_tokens
         (token_hash, username, device_id, label, created_at, last_seen_at)
       SELECT ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)`
    ).bind(session.tokenHash, username, session.deviceId, label.slice(0, 120), now, now, username),
    env.DB.prepare("UPDATE claims SET last_seen_at = ? WHERE username = ?").bind(now, username)
  ]);
}

export async function issueSession(
  c: Context<AppEnv>,
  username: string,
  label: string
): Promise<IssuedSession> {
  const session = await createSessionCredentials(c.env);
  await insertSessionToken(c.env, username, session, label);
  setSessionCookies(c, session);
  return session;
}

export function clearSessionCookies(c: Context<AppEnv>): void {
  setCookie(c, claimCookieName(c.env), "", {
    ...cookieOptions(c.env, true),
    maxAge: 0
  });
  setCookie(c, csrfCookieName(c.env), "", {
    ...cookieOptions(c.env, false),
    maxAge: 0
  });
}
