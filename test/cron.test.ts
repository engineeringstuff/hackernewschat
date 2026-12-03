import {
  env,
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext
} from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkHeartbeat,
  checkNotificationHealth,
  handleScheduled,
  refreshLists
} from "../src/worker/cron";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM cursor").run();
});

describe("cron", () => {
  it("treats missing and stale heartbeats as stale, but not a fresh one", async () => {
    const now = Math.floor(Date.now() / 1000);
    await expect(checkHeartbeat(env)).resolves.toBe(true);

    await env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('heartbeat', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    )
      .bind(now - 100)
      .run();
    await expect(checkHeartbeat(env)).resolves.toBe(true);

    await env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('heartbeat', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    )
      .bind(now)
      .run();
    await expect(checkHeartbeat(env)).resolves.toBe(false);
  });

  it("does not refresh lists while another cron holds the lease", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('list_snapshot_at:topstories', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
      ).bind(now + 120),
      env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('list_snapshot_at:newest', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
      ).bind(now + 120)
    ]);

    await refreshLists(env);

    const rows = await env.DB.prepare(
      "SELECT name, value FROM cursor WHERE name LIKE 'list_snapshot_at:%' ORDER BY name"
    ).all<{ name: string; value: number }>();
    expect(rows.results).toEqual([
      { name: "list_snapshot_at:newest", value: now + 120 },
      { name: "list_snapshot_at:topstories", value: now + 120 }
    ]);
  });

  it("runs the scheduled jobs and ensures the ticker", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('list_snapshot_at:topstories', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
      ).bind(now + 3600),
      env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('list_snapshot_at:newest', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
      ).bind(now + 3600),
      env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('notify_last_success', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
      ).bind(now),
      env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('last_prune_at', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
      ).bind(now - 7200)
    ]);

    const controller = createScheduledController({ cron: "* * * * *" });
    const ctx = createExecutionContext();
    await handleScheduled(controller, env, ctx);
    await waitOnExecutionContext(ctx);

    const lists = await env.DB.prepare(
      "SELECT name, value FROM cursor WHERE name IN ('list_snapshot_at:topstories','list_snapshot_at:newest') ORDER BY name"
    ).all<{ name: string; value: number }>();
    expect(lists.results).toHaveLength(2);
    expect(lists.results?.every((row) => row.value === now + 3600)).toBe(true);

    const stub = env.TICKER.get(env.TICKER.idFromName("global"));
    const status = await stub.fetch("https://ticker.internal/status");
    const payload = (await status.json()) as { alarm: number | null };
    expect(payload.alarm).not.toBeNull();

    const prune = await env.DB.prepare(
      "SELECT value FROM cursor WHERE name = 'last_prune_at'"
    ).first<{ value: number }>();
    expect(prune?.value).toBeGreaterThan(now - 3600);
  });

  it("alerts on stale notification/prune cursors and DLQ growth", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('notify_last_success', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
      ).bind(now - 1200),
      env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('last_prune_at', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
      ).bind(now - 4 * 60 * 60),
      env.DB.prepare(
        "INSERT INTO push_dlq (subscription_id, username, notification_id, comment_id, payload, reason, created_at) VALUES (1, 'alice', 1, 1, '{}', 'not_found', ?)"
      ).bind(now)
    ]);
    const dlqRows = Array.from({ length: 101 }, (_, index) =>
      env.DB.prepare(
        "INSERT INTO notify_dlq (comment_id, username, payload, created_at) VALUES (?, 'alice', '{}', ?)"
      ).bind(10_000 + index, now)
    );
    for (let index = 0; index < dlqRows.length; index += 50) {
      await env.DB.batch(dlqRows.slice(index, index + 50));
    }

    vi.stubGlobal("fetch", async () => new Response("ok"));
    await checkNotificationHealth({
      ...env,
      ALERT_WEBHOOK_URL: "https://alert.example"
    } as typeof env);

    const alerts = await env.DB.prepare(
      "SELECT name FROM cursor WHERE name LIKE 'alert:%' ORDER BY name"
    ).all<{ name: string }>();
    const names = alerts.results?.map((row) => row.name) ?? [];
    expect(names).toContain("alert:notification_lag");
    expect(names).toContain("alert:notification_dlq_growth");
    expect(names).toContain("alert:push_dlq_growth");
    expect(names).toContain("alert:prune_stale");
  });

  it("alerts on watch backlog, classification staleness, auth failures, and an open circuit", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM watch_pending"),
      env.DB.prepare("DELETE FROM topic_classify_queue"),
      env.DB.prepare("DELETE FROM topic_classification_failures"),
      env.DB.prepare(
        `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 501)
         INSERT INTO watch_pending
           (username, story_id, comment_count, latest_comment_id, latest_author, first_at, last_at, due_at)
         SELECT 'alice', n, 1, n, 'a', 0, 0, 0 FROM seq`
      ),
      env.DB.prepare(
        "INSERT INTO topic_classify_queue (story_id, next_attempt_at, created_at) VALUES (9001, 0, 0)"
      ),
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_jev_open_until', ?)").bind(
        now + 60
      ),
      env.DB.prepare(
        `INSERT INTO topic_classification_failures
           (story_id, topic_id, topic_revision, model, attempts, next_attempt_at, last_error)
         VALUES (9002, 'ai', 'revision', 'model', 1, 0, 'Jev HTTP 401')`
      )
    ]);

    vi.stubGlobal("fetch", async () => new Response("ok"));
    await checkNotificationHealth({
      ...env,
      TOPIC_CLASSIFY_ENABLED: "1",
      ALERT_WEBHOOK_URL: "https://alert.example"
    } as typeof env);

    const alerts = await env.DB.prepare(
      "SELECT name FROM cursor WHERE name LIKE 'alert:%' ORDER BY name"
    ).all<{ name: string }>();
    const names = alerts.results?.map((row) => row.name) ?? [];
    expect(names).toContain("alert:watch_pending_growth");
    expect(names).toContain("alert:topic_classification_stale");
    expect(names).toContain("alert:topic_provider_auth");
    expect(names).toContain("alert:topic_jev_circuit_open");
  });

  it("keeps legacy alerts when topic health queries fail", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('notify_last_success', ?)")
      .bind(now - 2_000)
      .run();

    const failingDb = new Proxy(env.DB, {
      get(target, property, receiver) {
        if (property === "prepare") {
          return (sql: string) => {
            if (sql.includes("FROM topic_") && !sql.includes("FROM cursor")) {
              throw new Error("missing topic table");
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });

    vi.stubGlobal("fetch", async () => new Response("ok"));
    await checkNotificationHealth({
      ...env,
      DB: failingDb,
      TOPIC_CLASSIFY_ENABLED: "1",
      ALERT_WEBHOOK_URL: "https://alert.example"
    } as typeof env);

    const alerts = await env.DB.prepare(
      "SELECT name FROM cursor WHERE name LIKE 'alert:%' ORDER BY name"
    ).all<{ name: string }>();
    const names = alerts.results?.map((row) => row.name) ?? [];
    expect(names).toContain("alert:notification_lag");
    expect(names).toContain("alert:topic_health_check_failed");
  });

  it("alerts when topic backlog thresholds are exceeded", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_jev_last_success_at', ?)")
      .bind(now)
      .run();

    const fakeCounts = new Proxy(env.DB, {
      get(target, property, receiver) {
        if (property === "prepare") {
          return (sql: string) => {
            const result = (() => {
              if (sql.includes("FROM topic_classify_queue")) return { n: 501 };
              if (sql.includes("FROM topic_fanout")) return { n: 501 };
              if (sql.includes("FROM topic_pending")) return { n: 5_001 };
              if (sql.includes("FROM topic_dlq")) return { n: 101 };
              if (sql.includes("FROM topic_digests")) return { n: 501 };
              if (sql.includes("FROM topic_classification_failures")) {
                return sql.includes("last_error") ? { n: 1 } : { n: 101 };
              }
              return null;
            })();
            if (!result) {
              return target.prepare(sql);
            }
            const statement = target.prepare(sql);
            return new Proxy(statement, {
              get(stmt, prop, rec) {
                if (prop === "first") {
                  return async () => result;
                }
                const value = Reflect.get(stmt, prop, rec);
                return typeof value === "function" ? value.bind(stmt) : value;
              }
            });
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });

    vi.stubGlobal("fetch", async () => new Response("ok"));
    await checkNotificationHealth({
      ...env,
      DB: fakeCounts,
      TOPIC_CLASSIFY_ENABLED: "1",
      ALERT_WEBHOOK_URL: "https://alert.example"
    } as typeof env);

    const alerts = await env.DB.prepare(
      "SELECT name FROM cursor WHERE name LIKE 'alert:%' ORDER BY name"
    ).all<{ name: string }>();
    const names = alerts.results?.map((row) => row.name) ?? [];
    expect(names).toContain("alert:topic_classify_backlog");
    expect(names).toContain("alert:topic_fanout_backlog");
    expect(names).toContain("alert:topic_pending_growth");
    expect(names).toContain("alert:topic_dlq_growth");
    expect(names).toContain("alert:topic_push_backlog");
    expect(names).toContain("alert:topic_classification_failures");
    expect(names).toContain("alert:topic_provider_auth");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
