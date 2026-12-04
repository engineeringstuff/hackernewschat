export const SITE_NAME = "Hack and Chat";
export const SITE_DESCRIPTION =
  "Hacker News replies by Web Push. Live threads, reply notifications, story watches, and a private inbox — no HN password.";
export const APP_DESCRIPTION =
  "Hack and Chat is a free, unofficial Hacker News companion. It links a public Hacker News username without a password and sends reply notifications, watched-thread digests, and optional web push. It never posts, votes, or submits on a user's behalf.";
export const DEFAULT_OG_IMAGE = "/og-image-v3.png";
export const CONTACT_EMAIL = "hello@hackandchat.com";
export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
export const OG_IMAGE_ALT = "Hack and Chat — Hacker News reply notifications, without a password.";
export const INDEXNOW_KEY = "5d8d529ac3fd47e69a0bcd155c992e4b";
export const INDEXNOW_KEY_PATH = `/${INDEXNOW_KEY}.txt`;

export function absoluteUrl(origin: string, path: string): string {
  const base = new URL(origin);
  if (!path) {
    return base.origin;
  }

  let url: URL;
  try {
    url = new URL(path, base);
  } catch {
    return base.origin;
  }

  if (url.origin !== base.origin) {
    return base.origin;
  }

  return `${base.origin}${url.pathname}${url.search}${url.hash}`;
}
