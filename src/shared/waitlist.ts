import { WAITLIST_KEY_PREFIX } from "./config";
import { sha256Hex } from "./crypto";

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) {
    return null;
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return null;
  }

  return email;
}

export async function waitlistKey(email: string): Promise<string> {
  return `${WAITLIST_KEY_PREFIX}${await sha256Hex(email)}`;
}
