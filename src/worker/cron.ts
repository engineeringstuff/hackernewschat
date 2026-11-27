import type { Env } from "../shared/env";
import { errorMessage, log } from "../shared/log";
import { LIST_REFRESH_INTERVALS, LIST_SNAPSHOT_LEASE_SECONDS } from "../shared/config";
import { refreshListSnapshots } from "./lists";
import type { ListName } from "./lists";

const HEARTBEAT_STALE_SECONDS = 90;

async function ensureTicker(env: Env, force: boolean): Promise<void> {
  try {
    const id = env.TICKER.idFromName("global");
    const stub = env.TICKER.get(id);
    const suffix = force ? "?force=1" : "";
    const response = await stub.fetch(`https://ticker.internal/ensure${suffix}`, {
      method: "POST"
    });

    if (!response.ok) {
      log("error", "ticker_ensure_failed", { status: response.status });
    }
  } catch (error) {
    log("error", "ticker_ensure_failed", { error: errorMessage(error) });
  }
}

async function checkHeartbeat(env: Env): Promise<boolean> {
  try {
    const row = await env.DB.prepare("SELECT value FROM cursor WHERE name = 'heartbeat'").first<{
      value: number;
    }>();

    if (!row) {
      log("error", "ticker_heartbeat_missing");
      return true;
    }

    const age = Math.floor(Date.now() / 1000) - row.value;
    if (age > HEARTBEAT_STALE_SECONDS) {
      log("warn", "ticker_heartbeat_stale", { age });
      return true;
    }

    return false;
  } catch (error) {
    log("error", "ticker_heartbeat_check_failed", { error: errorMessage(error) });
    return false;
  }
}

async function refreshLists(env: Env): Promise<void> {
  try {
    const now = Math.floor(Date.now() / 1000);
    const due: ListName[] = [];

    for (const name of ["topstories", "newest"] as const) {
      const row = await env.DB.prepare("SELECT value FROM cursor WHERE name = ?")
        .bind(`list_snapshot_at:${name}`)
        .first<{ value: number }>();

      if (!row || now - row.value >= LIST_REFRESH_INTERVALS[name]) {
        await env.DB.prepare(
          "INSERT INTO cursor (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
        )
          .bind(`list_snapshot_at:${name}`, now + LIST_SNAPSHOT_LEASE_SECONDS)
          .run();
        due.push(name);
      }
    }

    if (due.length === 0) {
      return;
    }

    const counts = await refreshListSnapshots(env, undefined, due);
    const completedAt = Math.floor(Date.now() / 1000);

    for (const name of due) {
      await env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
      )
        .bind(`list_snapshot_at:${name}`, completedAt)
        .run();
    }

    log("info", "list_snapshots_refreshed", counts);
  } catch (error) {
    log("error", "list_snapshot_cron_failed", { error: errorMessage(error) });
  }
}

export async function handleScheduled(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext
): Promise<void> {
  const staleHeartbeat = await checkHeartbeat(env);
  ctx.waitUntil(ensureTicker(env, staleHeartbeat));
  ctx.waitUntil(refreshLists(env));

  log("info", "cron", {
    cron: controller.cron,
    at: Date.now()
  });
}
