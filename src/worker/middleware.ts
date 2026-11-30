import { getCookie } from "hono/cookie";
import type { MiddlewareHandler } from "hono";
import { BASE_SECURITY_HEADERS, contentSecurityPolicy } from "../shared/security";
import type { AppEnv } from "../shared/env";
import { constantTimeEqual, csrfCookieName } from "./identity";

function isClaimPath(path: string): boolean {
  return (
    path === "/claim" ||
    path.startsWith("/claim/") ||
    path === "/pair" ||
    path.startsWith("/pair/") ||
    path === "/recover" ||
    path.startsWith("/recover/") ||
    path.startsWith("/api/claim") ||
    path.startsWith("/api/pair") ||
    path.startsWith("/api/verify") ||
    path.startsWith("/api/recover")
  );
}

export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  const requestId = crypto.randomUUID();

  c.set("requestId", requestId);

  c.header("X-Request-Id", requestId);
  c.header("Content-Security-Policy", contentSecurityPolicy(isClaimPath(c.req.path)));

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
    const sameSiteFetch =
      (origin === undefined || origin === "null") &&
      c.req.header("sec-fetch-site") === "same-origin";
    if (origin !== expected && !sameSiteFetch) {
      return c.json({ error: "csrf_origin_mismatch" }, 403);
    }
  }

  await next();
};

export const csrfTokenGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const cookie = getCookie(c, csrfCookieName(c.env));
    const header = c.req.header("x-csrf-token");

    if (!cookie || !header || !constantTimeEqual(cookie, header)) {
      return c.json({ error: "csrf_token_mismatch" }, 403);
    }
  }

  await next();
};

export const privateNoStore: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("Vary", "Cookie");
  await next();
};
