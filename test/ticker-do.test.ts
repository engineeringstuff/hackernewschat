import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

const TICKER = "global";

function stub() {
  return env.TICKER.get(env.TICKER.idFromName(TICKER));
}

function emptySearch(): Response {
  return new Response(
    JSON.stringify({ hits: [], nbHits: 0, page: 0, nbPages: 0, hitsPerPage: 1000 }),
    { headers: { "content-type": "application/json" } }
  );
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM notifications"),
    env.DB.prepare("DELETE FROM notify_pending"),
    env.DB.prepare("DELETE FROM notify_dlq"),
    env.DB.prepare("DELETE FROM push_subs"),
    env.DB.prepare("DELETE FROM cap_seen"),
    env.DB.prepare("DELETE FROM cap_counters"),
    env.DB.prepare("DELETE FROM comment_authors"),
    env.DB.prepare("DELETE FROM claimed_comments"),
    env.DB.prepare("DELETE FROM claimed_stories"),
    env.DB.prepare("DELETE FROM watched_stories"),
    env.DB.prepare("DELETE FROM saved_stories"),
    env.DB.prepare("DELETE FROM watch_pending"),
    env.DB.prepare("DELETE FROM watch_seen"),
    env.DB.prepare("DELETE FROM claims"),
    env.DB.prepare("DELETE FROM cursor")
  ]);
});

describe("Ticker alarm", () => {
  it("refreshes idle health cursors and the heartbeat", async () => {
    await runInDurableObject(stub(), async (instance) => {
      await (instance as unknown as { alarm(): Promise<void> }).alarm();
    });

    const cursors = await env.DB.prepare(
      "SELECT name, value FROM cursor WHERE name IN ('heartbeat', 'notify_last_success', 'notify_tail_at')"
    ).all<{ name: string; value: number }>();
    const values = Object.fromEntries((cursors.results ?? []).map((row) => [row.name, row.value]));
    const heartbeat = values.heartbeat ?? 0;
    const lastSuccess = values.notify_last_success ?? 0;
    const tailAt = values.notify_tail_at ?? 0;
    expect(heartbeat).toBeGreaterThan(0);
    expect(Math.abs(lastSuccess - heartbeat)).toBeLessThanOrEqual(1);
    expect(Math.abs(tailAt - heartbeat)).toBeLessThanOrEqual(1);
  });

  it("runs the notification pipeline when claims exist", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO claims (username, created_at, notify_since, verified_at) VALUES (?, ?, ?, ?)"
    )
      .bind("alice", now, now - 120, now)
      .run();
    await env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('notify_last_success', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    )
      .bind(now - 120)
      .run();

    await runInDurableObject(stub(), async (instance) => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (input) => {
        const url = String(input);
        if (url.includes("search_by_date")) {
          return emptySearch();
        }
        return new Response("not found", { status: 404 });
      };

      try {
        await (instance as unknown as { alarm(): Promise<void> }).alarm();
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    const cursors = await env.DB.prepare(
      "SELECT name, value FROM cursor WHERE name IN ('heartbeat', 'notify_last_success', 'notify_tail_at')"
    ).all<{ name: string; value: number }>();
    const values = Object.fromEntries((cursors.results ?? []).map((row) => [row.name, row.value]));
    expect(values.heartbeat ?? 0).toBeGreaterThanOrEqual(now);
    expect(values.notify_last_success ?? 0).toBeGreaterThan(now - 120);
    expect(values.notify_tail_at ?? 0).toBeGreaterThanOrEqual(now);
  });
});
