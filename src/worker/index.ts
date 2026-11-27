import type { Env } from "../shared/env";
import type { PushMessage } from "../shared/queue";
import { createApp } from "./app";
import { handleScheduled } from "./cron";
import { handleQueue } from "./queue";

export { Ticker } from "../ticker";

const app = createApp();

export default {
  fetch: app.fetch,
  queue: handleQueue,
  scheduled: handleScheduled
} satisfies ExportedHandler<Env, PushMessage>;
