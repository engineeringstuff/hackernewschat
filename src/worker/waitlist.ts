import type { Env } from "../shared/env";
import { waitlistKey } from "../shared/waitlist";

export async function saveWaitlistEmail(env: Env, email: string): Promise<void> {
  await env.WAITLIST.put(
    await waitlistKey(email),
    JSON.stringify({
      email,
      createdAt: Date.now()
    })
  );
}
