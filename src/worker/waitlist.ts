import type { Env } from "../shared/env";
import { waitlistKey } from "../shared/waitlist";

const WAITLIST_TTL_SECONDS = 365 * 24 * 60 * 60;

export async function saveWaitlistEmail(env: Env, email: string): Promise<void> {
  await env.WAITLIST.put(
    await waitlistKey(email),
    JSON.stringify({
      email,
      createdAt: Date.now()
    }),
    { expirationTtl: WAITLIST_TTL_SECONDS }
  );
}

export async function deleteWaitlistEmail(env: Env, email: string): Promise<void> {
  await env.WAITLIST.delete(await waitlistKey(email));
}
