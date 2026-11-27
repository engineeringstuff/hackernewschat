import { Hono } from "hono";
import type { AppEnv } from "../../shared/env";
import { csrfGuard } from "../middleware";

export const account = new Hono<AppEnv>();

account.use("*", csrfGuard);

account.get("/unread", (c) => c.json({ error: "not_implemented" }, 501));

account.post("/notifications/read", (c) => c.json({ error: "not_implemented" }, 501));
account.post("/notifications/dismiss", (c) => c.json({ error: "not_implemented" }, 501));
account.post("/notifications/restore", (c) => c.json({ error: "not_implemented" }, 501));

account.post("/prefs", (c) => c.json({ error: "not_implemented" }, 501));
account.post("/mute", (c) => c.json({ error: "not_implemented" }, 501));

account.get("/devices", (c) => c.json({ error: "not_implemented" }, 501));
account.post("/devices/revoke", (c) => c.json({ error: "not_implemented" }, 501));

account.get("/account/export", (c) => c.json({ error: "not_implemented" }, 501));
account.post("/account/purge", (c) => c.json({ error: "not_implemented" }, 501));

account.post("/push/subscribe", (c) => c.json({ error: "not_implemented" }, 501));
account.post("/push/unsubscribe", (c) => c.json({ error: "not_implemented" }, 501));
