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
});

afterEach(() => {
  vi.unstubAllGlobals();
});
