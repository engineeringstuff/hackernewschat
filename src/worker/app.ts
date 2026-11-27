import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { MAX_JSON_BODY_BYTES } from "../shared/config";
import type { AppEnv } from "../shared/env";
import { HttpError, ResponseTooLargeError } from "../shared/http";
import { errorMessage, log } from "../shared/log";
import { securityHeaders } from "./middleware";
import { renderErrorPage, renderNotFoundPage } from "./render";
import { account } from "./routes/account";
import { api } from "./routes/api";
import { claims } from "./routes/claims";
import { pages } from "./routes/pages";

function isApiPath(path: string): boolean {
  return path === "/api" || path.startsWith("/api/");
}

export function createApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use("*", securityHeaders);
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: MAX_JSON_BODY_BYTES,
      onError: (c) => c.json({ error: "payload_too_large" }, 413)
    })
  );

  app.route("/", pages);
  app.route("/api", api);
  app.route("/api", claims);
  app.route("/api", account);

  app.notFound((c) => {
    if (isApiPath(c.req.path)) {
      return c.json({ error: "not_found" }, 404);
    }

    return c.html(renderNotFoundPage(), 404);
  });

  app.onError((error, c) => {
    log("error", "request_failed", {
      requestId: c.get("requestId"),
      path: c.req.path,
      error: errorMessage(error)
    });

    if (error instanceof HttpError || error instanceof ResponseTooLargeError) {
      return c.json({ error: "upstream_unavailable" }, 502);
    }

    if (isApiPath(c.req.path)) {
      return c.json({ error: "internal_error" }, 500);
    }

    return c.html(renderErrorPage(), 500);
  });

  return app;
}
