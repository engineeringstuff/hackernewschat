import type { Env } from "../shared/env";
import type { PushMessage } from "../shared/queue";
import { createApp } from "./app";
import { handleScheduled } from "./cron";
import { handleQueue } from "./queue";

export { Ticker } from "../ticker";

const app = createApp();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === "www.hackandchat.com") {
      url.hostname = "hackandchat.com";
      return Response.redirect(url.toString(), 301);
    }
    if (env.REDIRECT_TO) {
      return Response.redirect(
        `${env.REDIRECT_TO.replace(/\/$/, "")}${url.pathname}${url.search}`,
        301
      );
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
