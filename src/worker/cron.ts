import type { Env } from "../shared/env";
import { alert } from "../shared/alert";
import thresholds from "../../config/health-thresholds.json";
import { errorMessage, log } from "../shared/log";
import { LIST_REFRESH_INTERVALS, LIST_SNAPSHOT_LEASE_SECONDS } from "../shared/config";
import { searchStoriesByAuthor } from "../shared/hn";
import { LIST_NAMES } from "../shared/lists";
import { refreshListSnapshots } from "./lists";
import { pruneJob } from "./prune";
import { capturePage1Topics } from "./topics/capture";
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
    const [cursor, pending, dlq, watchPending, pushDlq] = await Promise.all([
      env.DB.prepare(
        "SELECT name, value FROM cursor WHERE name IN ('notify_last_success','last_prune_at','topic_jev_last_success_at','topic_jev_open_until')"
      ).all<{ name: string; value: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM notify_pending").first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM notify_dlq").first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM watch_pending").first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM push_dlq").first<{ n: number }>()
    ]);
    const values = new Map((cursor.results ?? []).map((row) => [row.name, row.value]));
    const notifyAt = values.get("notify_last_success");
    const pruneAt = values.get("last_prune_at");
    const jevSuccessAt = values.get("topic_jev_last_success_at");
    const jevOpenUntil = values.get("topic_jev_open_until") ?? 0;

    if (notifyAt && now - notifyAt > thresholds.notifyLagSeconds) {
      await alert(env, "notification_lag", { lagSeconds: now - notifyAt });
    }
    if ((pending?.n ?? 0) > thresholds.notifyPending) {
      await alert(env, "notification_pending_growth", { pending: pending?.n });
    }
    if ((dlq?.n ?? 0) > thresholds.notifyDlq) {
      await alert(env, "notification_dlq_growth", { dlq: dlq?.n });
    }
    if ((watchPending?.n ?? 0) > thresholds.watchPending) {
      await alert(env, "watch_pending_growth", { pending: watchPending?.n });
    }
    if ((pushDlq?.n ?? 0) > thresholds.pushDlq) {
      await alert(env, "push_dlq_growth", { dlq: pushDlq?.n });
    }
    if (pruneAt && now - pruneAt > thresholds.pruneStaleSeconds) {
      await alert(env, "prune_stale", { lagSeconds: now - pruneAt });
    }

    if (env.TOPIC_CLASSIFY_ENABLED !== "1") {
      return;
    }

    let topicQueue: { n: number } | null = null;
    let topicFanout: { n: number } | null = null;
    let topicPending: { n: number } | null = null;
    let topicDlq: { n: number } | null = null;
    let topicPushPending: { n: number } | null = null;
    let topicFailures: { n: number } | null = null;
    let topicAuth: { n: number } | null = null;
    try {
      [
        topicQueue,
        topicFanout,
        topicPending,
        topicDlq,
        topicPushPending,
        topicFailures,
        topicAuth
      ] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS n FROM topic_classify_queue").first<{ n: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS n FROM topic_fanout").first<{ n: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS n FROM topic_pending").first<{ n: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS n FROM topic_dlq").first<{ n: number }>(),
        env.DB.prepare(
          "SELECT COUNT(*) AS n FROM topic_digests WHERE push_state IN ('pending','failed')"
        ).first<{ n: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS n FROM topic_classification_failures").first<{
          n: number;
        }>(),
        env.DB.prepare(
          `SELECT COUNT(*) AS n FROM topic_classification_failures
              WHERE last_error LIKE 'Jev HTTP 401%' OR last_error LIKE 'Jev HTTP 403%'`
        ).first<{ n: number }>()
      ]);
    } catch (error) {
      await alert(env, "topic_health_check_failed", { error: errorMessage(error) });
      log("error", "topic_health_check_failed", { error: errorMessage(error) });
      return;
    }

    if ((topicQueue?.n ?? 0) > thresholds.topicQueue) {
      await alert(env, "topic_classify_backlog", { queue: topicQueue?.n });
    }
    if (
      (topicQueue?.n ?? 0) > 0 &&
      (!jevSuccessAt || now - jevSuccessAt > thresholds.topicClassificationStaleSeconds)
    ) {
      await alert(env, "topic_classification_stale", {
        queue: topicQueue?.n,
        lagSeconds: jevSuccessAt ? now - jevSuccessAt : null
      });
    }
    if ((topicFanout?.n ?? 0) > thresholds.topicFanout) {
      await alert(env, "topic_fanout_backlog", { fanout: topicFanout?.n });
    }
    if ((topicPending?.n ?? 0) > thresholds.topicPending) {
      await alert(env, "topic_pending_growth", { pending: topicPending?.n });
    }
    if ((topicDlq?.n ?? 0) > thresholds.topicDlq) {
      await alert(env, "topic_dlq_growth", { dlq: topicDlq?.n });
    }
    if ((topicPushPending?.n ?? 0) > thresholds.topicPushBacklog) {
      await alert(env, "topic_push_backlog", { digests: topicPushPending?.n });
    }
    if ((topicFailures?.n ?? 0) > thresholds.topicClassifyFailures) {
      await alert(env, "topic_classification_failures", { failures: topicFailures?.n });
    }
    if ((topicAuth?.n ?? 0) > 0) {
      await alert(env, "topic_provider_auth", { failures: topicAuth?.n });
    }
    if (jevOpenUntil > now) {
      await alert(env, "topic_jev_circuit_open", { openUntil: jevOpenUntil });
    }
  } catch (error) {
    log("error", "notification_health_check_failed", { error: errorMessage(error) });
  }
}

export async function refreshLists(env: Env): Promise<void> {
  try {
    const now = Math.floor(Date.now() / 1000);
    const due: ListName[] = [];

    for (const name of LIST_NAMES) {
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

    const counts = await refreshListSnapshots(env, undefined, due, async (name, snapshot) => {
      if (name === "topstories") {
        await capturePage1Topics(env, snapshot);
      }
    });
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
