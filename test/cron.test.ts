import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { checkHeartbeat, refreshLists } from "../src/worker/cron";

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
});
