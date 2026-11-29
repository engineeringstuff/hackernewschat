import type { Env } from "../shared/env";
import { alert } from "../shared/alert";
import { errorMessage, log } from "../shared/log";
import { LIST_REFRESH_INTERVALS, LIST_SNAPSHOT_LEASE_SECONDS } from "../shared/config";
import { searchStoriesByAuthor } from "../shared/hn";
import { refreshListSnapshots } from "./lists";
import { pruneJob } from "./prune";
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

export async function checkHeartbeat(env: Env): Promise<boolean> {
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
      await alert(env, "ticker_heartbeat_stale", { age });
      return true;
    }

    return false;
  } catch (error) {
    log("error", "ticker_heartbeat_check_failed", { error: errorMessage(error) });
    return false;
  }
}

export async function checkNotificationHealth(env: Env): Promise<void> {
  try {
    const now = Math.floor(Date.now() / 1000);
    const [cursor, pending, dlq, pushDlq] = await Promise.all([
      env.DB.prepare(
        "SELECT name, value FROM cursor WHERE name IN ('notify_last_success','last_prune_at')"
      ).all<{ name: string; value: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM notify_pending").first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM notify_dlq").first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM push_dlq").first<{ n: number }>()
    ]);
    const values = new Map((cursor.results ?? []).map((row) => [row.name, row.value]));
    const notifyAt = values.get("notify_last_success");
    const pruneAt = values.get("last_prune_at");

    if (notifyAt && now - notifyAt > 15 * 60) {
      await alert(env, "notification_lag", { lagSeconds: now - notifyAt });
    }
    if ((pending?.n ?? 0) > 500) {
      await alert(env, "notification_pending_growth", { pending: pending?.n });
    }
    if ((dlq?.n ?? 0) > 100) {
      await alert(env, "notification_dlq_growth", { dlq: dlq?.n });
    }
    if ((pushDlq?.n ?? 0) > 0) {
      await alert(env, "push_dlq_growth", { dlq: pushDlq?.n });
    }
    if (pruneAt && now - pruneAt > 2 * 60 * 60) {
      await alert(env, "prune_stale", { lagSeconds: now - pruneAt });
    }
  } catch (error) {
    log("error", "notification_health_check_failed", { error: errorMessage(error) });
  }
}

export async function refreshLists(env: Env): Promise<void> {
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

async function refreshClaimedStories(env: Env): Promise<void> {
  try {
    const now = Math.floor(Date.now() / 1000);
    const lastRow = await env.DB.prepare(
      "SELECT value FROM cursor WHERE name = 'claimed_stories_refresh_at'"
    ).first<{ value: number }>();
    const offsetRow = await env.DB.prepare(
      "SELECT value FROM cursor WHERE name = 'claimed_stories_refresh_offset'"
    ).first<{ value: number }>();
    const offset = offsetRow?.value ?? 0;

    if (offset === 0 && lastRow && now - lastRow.value < 86_400) {
      return;
    }

    const claims = await env.DB.prepare(
      "SELECT username FROM claims ORDER BY username LIMIT 5 OFFSET ?"
    )
      .bind(offset)
      .all<{ username: string }>();
    const rows = claims.results ?? [];

    if (rows.length === 0) {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO cursor (name, value) VALUES ('claimed_stories_refresh_offset', 0) ON CONFLICT(name) DO UPDATE SET value = 0"
        ),
        env.DB.prepare(
          "INSERT INTO cursor (name, value) VALUES ('claimed_stories_refresh_at', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
        ).bind(now)
      ]);
      return;
    }

    for (const claim of rows) {
      const hits = await searchStoriesByAuthor(env, claim.username);
      const statements = hits
        .filter((hit) => Number.isSafeInteger(Number(hit.objectID)))
        .map((hit) =>
          env.DB.prepare(
            `INSERT INTO claimed_stories (story_id, username, created_at_i)
             SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)
             ON CONFLICT(story_id) DO NOTHING`
          ).bind(Number(hit.objectID), claim.username, hit.created_at_i, claim.username)
        );

      for (let index = 0; index < statements.length; index += 100) {
        await env.DB.batch(statements.slice(index, index + 100));
      }
    }

    const nextOffset = offset + rows.length;
    if (rows.length < 5) {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO cursor (name, value) VALUES ('claimed_stories_refresh_offset', 0) ON CONFLICT(name) DO UPDATE SET value = 0"
        ),
        env.DB.prepare(
          "INSERT INTO cursor (name, value) VALUES ('claimed_stories_refresh_at', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
        ).bind(now)
      ]);
    } else {
      await env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('claimed_stories_refresh_offset', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
      )
        .bind(nextOffset)
        .run();
    }
  } catch (error) {
    log("error", "claimed_stories_refresh_job_failed", {
      error: errorMessage(error)
    });
  }
}

export async function handleScheduled(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext
): Promise<void> {
  const staleHeartbeat = await checkHeartbeat(env);
  ctx.waitUntil(ensureTicker(env, staleHeartbeat));
  ctx.waitUntil(checkNotificationHealth(env));
  ctx.waitUntil(refreshLists(env));
  ctx.waitUntil(refreshClaimedStories(env));
  ctx.waitUntil(pruneJob(env));

  log("info", "cron", {
    cron: controller.cron,
    at: Date.now()
  });
}
