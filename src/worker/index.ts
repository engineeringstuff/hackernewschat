import type { Env } from "../shared/env";
import type { PushMessage } from "../shared/queue";
import { createApp } from "./app";
import { handleScheduled } from "./cron";
import { handleQueue } from "./queue";
import { redirectForHost } from "./redirects";

export { Ticker } from "../ticker";

const app = createApp();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const redirect = redirectForHost(url, env.REDIRECT_TO);
    if (redirect) {
      return redirect;
    }
    return app.fetch(request, env, ctx);
  },
  async queue(batch: MessageBatch<PushMessage>, env: Env, ctx: ExecutionContext): Promise<void> {
    if (env.REDIRECT_TO) {
      return;
    }
    await handleQueue(batch, env, ctx);
  },
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (env.REDIRECT_TO) {
      return;
    }
    await handleScheduled(controller, env, ctx);
  }
} satisfies ExportedHandler<Env, PushMessage>;
