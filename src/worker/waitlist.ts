import type { Env } from "../shared/env";
import { sha256Hex } from "../shared/crypto";
import { waitlistKey } from "../shared/waitlist";

const WAITLIST_TTL_SECONDS = 365 * 24 * 60 * 60;

export async function saveWaitlistEmail(env: Env, email: string): Promise<string | null> {
  const key = await waitlistKey(email);
  const existing = await env.WAITLIST.get(key);
  if (existing) {
    return null;
  }

  const deleteToken = crypto.randomUUID().replace(/-/g, "");
  await env.WAITLIST.put(
    key,
    JSON.stringify({
      email,
      createdAt: Date.now(),
      deleteTokenHash: await sha256Hex(deleteToken)
    }),
    { expirationTtl: WAITLIST_TTL_SECONDS }
  );
  return deleteToken;
}

export async function waitlistCookieName(email: string): Promise<string> {
  return `waitlist_delete_${(await sha256Hex(email)).slice(0, 16)}`;
}

export async function verifyWaitlistDelete(
  env: Env,
  email: string,
  deleteToken: string
): Promise<boolean> {
  const raw = await env.WAITLIST.get(await waitlistKey(email));
  if (!raw) {
    return false;
  }
  try {
    const value = JSON.parse(raw) as { deleteTokenHash?: string };
    return Boolean(
      value.deleteTokenHash && value.deleteTokenHash === (await sha256Hex(deleteToken))
    );
  } catch {
    return false;
  }
}

export async function deleteWaitlistEmail(env: Env, email: string): Promise<void> {
  await env.WAITLIST.delete(await waitlistKey(email));
}
