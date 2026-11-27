import { Hono } from "hono";
import type { AppEnv } from "../../shared/env";
import { csrfGuard } from "../middleware";

export const claims = new Hono<AppEnv>();

claims.use("*", csrfGuard);

claims.post("/claim", (c) => c.json({ error: "not_implemented" }, 501));
claims.post("/pair", (c) => c.json({ error: "not_implemented" }, 501));
claims.post("/verify/start", (c) => c.json({ error: "not_implemented" }, 501));
claims.post("/verify/check", (c) => c.json({ error: "not_implemented" }, 501));
