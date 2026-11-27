import type { MiddlewareHandler } from "hono";
import { BASE_SECURITY_HEADERS, contentSecurityPolicy } from "../shared/security";
import type { AppEnv } from "../shared/env";

function isClaimPath(path: string): boolean {
  return (
    path.startsWith("/api/claim") || path.startsWith("/api/pair") || path.startsWith("/api/verify")
  );
}

export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const requestId = crypto.randomUUID();

  c.set("cspNonce", nonce);
  c.set("requestId", requestId);

  c.header("X-Request-Id", requestId);
  c.header("Content-Security-Policy", contentSecurityPolicy(nonce, isClaimPath(c.req.path)));

  if (c.env.ENVIRONMENT === "staging") {
    c.header("X-Robots-Tag", "noindex, nofollow");
  }

  for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    c.header(name, value);
  }

  await next();
};

export const noindex: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  await next();
};

export const csrfGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("origin");
    const expected = new URL(c.req.url).origin;
    if (origin !== expected) {
      return c.json({ error: "csrf_origin_mismatch" }, 403);
    }
  }

  await next();
};
