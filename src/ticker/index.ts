import { DurableObject } from "cloudflare:workers";
import type { Env } from "../shared/env";
import { errorMessage, log } from "../shared/log";
import { loadTopicConfig } from "../shared/topics";
import { runTopicTick } from "../worker/topics/worker";
import { isTickerIdle, markNotificationIdle, runNotificationTick } from "./ingest";
import { revalidateDeletedNotifications } from "./revalidate";

const TICK_INTERVAL_MS = 30_000;

export class Ticker extends DurableObject<Env> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/ensure") {
      const force = url.searchParams.get("force") === "1";
      await this.ensureAlarm(force);
      return Response.json({ ok: true, alarm: await this.ctx.storage.getAlarm() });
    }

    if (url.pathname === "/status") {
      return Response.json({ ok: true, alarm: await this.ctx.storage.getAlarm() });
    }

    return new Response("Not found", { status: 404 });
  }

  async ensureAlarm(force = false): Promise<void> {
    const alarm = await this.ctx.storage.getAlarm();

    if (alarm === null || force) {
      await this.ctx.storage.setAlarm(Date.now() + TICK_INTERVAL_MS);
    }
  }

  override async alarm(): Promise<void> {
    if (this.env.REDIRECT_TO) {
      return;
    }

    let idle = false;

    try {
      idle = await isTickerIdle(this.env);
    } catch (error) {
      log("warn", "ticker_idle_check_failed", { error: errorMessage(error) });
    }

    try {
      try {
        if (idle) {
          await markNotificationIdle(this.env, Math.floor(Date.now() / 1000));
        } else {
          await runNotificationTick(this.env);
          await revalidateDeletedNotifications(this.env);
        }
      } catch (error) {
        log("error", "ticker_notification_failed", { error: errorMessage(error) });
      }

      if (this.env.TOPIC_CLASSIFY_ENABLED === "1") {
        try {
          const topicConfig = loadTopicConfig(this.env);
          await runTopicTick(this.env, topicConfig);
        } catch (error) {
          log("error", "topic_tick_failed", { error: errorMessage(error) });
        }
      }

      await this.tick();
    } catch (error) {
      log("error", "ticker_tick_failed", { error: errorMessage(error) });
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + TICK_INTERVAL_MS);
    }
  }

  private async tick(): Promise<void> {
    const now = Math.floor(Date.now() / 1000);

    await this.env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('heartbeat', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    )
      .bind(now)
      .run();
  }
}
