import type { Env } from "./env";
export const PUSH_VAPID_VERSION = 1;
export const PUSH_CLICK_TTL_SECONDS = 24 * 60 * 60;
export const PUSH_HOURLY_LIMIT = 10;
export const PUSH_WATCH_HOURLY_LIMIT = 4;
export const PUSH_MAX_SUBSCRIPTIONS_PER_USER = 10;

const ALLOWED_PUSH_HOSTS = [
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com"
];
const ALLOWED_PUSH_SUFFIXES = [".push.apple.com", ".notify.windows.com"];
const KEY_PATTERN = /^[A-Za-z0-9_-]{16,200}$/;
const encoder = new TextEncoder();

function base64UrlToBytes(value: string): Uint8Array | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
    return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function hexToBytes(value: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    return null;
  }
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

async function hmac(
  secret: string,
  value: string,
  verifySignature?: Uint8Array
): Promise<Uint8Array | boolean> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    verifySignature ? ["verify"] : ["sign"]
  );
  const data = encoder.encode(value);

  if (verifySignature) {
    return crypto.subtle.verify("HMAC", key, verifySignature, data);
  }

  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function validatePushEndpoint(value: unknown): string | null {
  if (typeof value !== "string" || value.length < 20 || value.length > 2048) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    return null;
  }
  if (url.port && url.port !== "443") {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (host.startsWith("[") || /^[0-9.]+$/.test(host)) {
    return null;
  }
  if (
    !ALLOWED_PUSH_HOSTS.includes(host) &&
    !ALLOWED_PUSH_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return null;
  }

  return url.href;
}

export function validatePushKeys(p256dh: unknown, auth: unknown): boolean {
  if (
    typeof p256dh !== "string" ||
    typeof auth !== "string" ||
    !KEY_PATTERN.test(p256dh) ||
    !KEY_PATTERN.test(auth)
  ) {
    return false;
  }

  const publicKey = base64UrlToBytes(p256dh);
  const authSecret = base64UrlToBytes(auth);
  return Boolean(
    publicKey &&
    publicKey.length === 65 &&
    publicKey[0] === 0x04 &&
    authSecret &&
    authSecret.length === 16
  );
}

function validVapidPublicKey(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  const bytes = base64UrlToBytes(value);
  return Boolean(bytes && bytes.length === 65 && bytes[0] === 0x04);
}

function validVapidPrivateKey(value: string | undefined): boolean {
  if (!value || !KEY_PATTERN.test(value)) {
    return false;
  }
  return base64UrlToBytes(value)?.length === 32;
}

function validVapidSubject(value: string | undefined): boolean {
  return Boolean(value && /^(mailto:|https:\/\/)/.test(value) && value.length <= 512);
}

export function pushConfigured(env: Env): boolean {
  return Boolean(
    env.CLICK_HMAC_SECRET &&
    validVapidPublicKey(env.VAPID_PUBLIC_KEY) &&
    validVapidPrivateKey(env.VAPID_PRIVATE_KEY) &&
    validVapidSubject(env.VAPID_SUBJECT)
  );
}

function encodeBase64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function vapidFingerprint(env: Env): Promise<string | null> {
  if (!env.VAPID_PUBLIC_KEY) {
    return null;
  }
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(env.VAPID_PUBLIC_KEY));
  return toHex(new Uint8Array(digest));
}

let vapidPairCache: { key: string; valid: boolean; expiresAt: number } | null = null;

export async function vapidKeyPairValid(env: Env): Promise<boolean> {
  if (!pushConfigured(env)) {
    return false;
  }

  const cacheKey = `${env.VAPID_PUBLIC_KEY}:${env.VAPID_PRIVATE_KEY}:${env.VAPID_SUBJECT}`;
  if (vapidPairCache && vapidPairCache.key === cacheKey && Date.now() < vapidPairCache.expiresAt) {
    return vapidPairCache.valid;
  }

  const publicBytes = base64UrlToBytes(env.VAPID_PUBLIC_KEY as string);
  const privateBytes = base64UrlToBytes(env.VAPID_PRIVATE_KEY as string);
  if (!publicBytes || !privateBytes) {
    return false;
  }

  try {
    const publicKey = await crypto.subtle.importKey(
      "raw",
      publicBytes,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    const privateKey = await crypto.subtle.importKey(
      "jwk",
      {
        kty: "EC",
        crv: "P-256",
        x: encodeBase64Url(publicBytes.slice(1, 33)),
        y: encodeBase64Url(publicBytes.slice(33, 65)),
        d: env.VAPID_PRIVATE_KEY
      },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"]
    );
    const challenge = encoder.encode("hackandchat-vapid-check");
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      challenge
    );
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      signature,
      challenge
    );
    vapidPairCache = { key: cacheKey, valid, expiresAt: Date.now() + 5 * 60_000 };
    return valid;
  } catch {
    vapidPairCache = { key: cacheKey, valid: false, expiresAt: Date.now() + 60_000 };
    return false;
  }
}

function clickPayload(
  subscriptionId: number,
  expiresAt: number,
  storyId: number | null,
  commentId: number,
  kind: "reply" | "topic" | null
): string {
  const value = `${subscriptionId}:${expiresAt}:${storyId ?? 0}:${commentId}`;
  return kind ? `${kind}:${value}` : value;
}

export async function signPushClick(
  env: Env,
  subscriptionId: number,
  expiresAt: number,
  storyId: number | null,
  commentId: number,
  kind: "reply" | "topic" = "reply"
): Promise<string | null> {
  if (!env.CLICK_HMAC_SECRET) {
    return null;
  }

  const signature = await hmac(
    env.CLICK_HMAC_SECRET,
    clickPayload(subscriptionId, expiresAt, storyId, commentId, kind)
  );
  return toHex(signature as Uint8Array);
}

export async function verifyPushClick(
  env: Env,
  subscriptionId: number,
  expiresAt: number,
  signature: string,
  storyId: number | null,
  commentId: number,
  now = Math.floor(Date.now() / 1000),
  kind: "reply" | "topic" = "reply"
): Promise<boolean> {
  if (!env.CLICK_HMAC_SECRET || expiresAt <= now) {
    return false;
  }

  const bytes = hexToBytes(signature);
  if (!bytes) {
    return false;
  }

  const valid = await hmac(
    env.CLICK_HMAC_SECRET,
    clickPayload(subscriptionId, expiresAt, storyId, commentId, kind),
    bytes
  );
  if (valid === true) {
    return true;
  }

  if (kind === "reply") {
    return (
      (await hmac(
        env.CLICK_HMAC_SECRET,
        clickPayload(subscriptionId, expiresAt, storyId, commentId, null),
        bytes
      )) === true
    );
  }

  return false;
}

export async function hashPushClickSignature(signature: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(signature));
  return toHex(new Uint8Array(digest));
}

export async function pushClickUrl(
  env: Env,
  subscriptionId: number,
  storyId: number | null,
  commentId: number,
  now = Math.floor(Date.now() / 1000)
): Promise<string | null> {
  const expiresAt = now + PUSH_CLICK_TTL_SECONDS;
  const signature = await signPushClick(
    env,
    subscriptionId,
    expiresAt,
    storyId,
    commentId,
    "reply"
  );
  if (!signature) {
    return null;
  }

  const base = storyId ? `/item?id=${storyId}` : "/notifications";
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}ref=push&sub=${subscriptionId}&sig=${signature}&exp=${expiresAt}&comment=${commentId}#comment-${commentId}`;
}

export async function pushDigestClickUrl(
  env: Env,
  subscriptionId: number,
  digestId: number,
  now = Math.floor(Date.now() / 1000)
): Promise<string | null> {
  const expiresAt = now + PUSH_CLICK_TTL_SECONDS;
  const signature = await signPushClick(env, subscriptionId, expiresAt, null, digestId, "topic");
  if (!signature) {
    return null;
  }

  return `/notifications?filter=topics&ref=push&sub=${subscriptionId}&sig=${signature}&exp=${expiresAt}&digest=${digestId}#digest-${digestId}`;
}
