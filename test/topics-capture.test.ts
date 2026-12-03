import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ListSnapshot } from "../src/shared/lists";
import { capturePage1Topics } from "../src/worker/topics/capture";

function items(ids: number[]): ListSnapshot["items"] {
  return ids.map((id) => ({ id, title: `Story ${id}`, by: "pg" }));
}

async function reset(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM story_page1"),
    env.DB.prepare("DELETE FROM topic_classify_queue"),
    env.DB.prepare("DELETE FROM cursor WHERE name = 'topic_launch_seeded'")
  ]);
}

beforeEach(reset);
afterEach(reset);

describe("capturePage1Topics", () => {
  it("captures a full page, suppresses launch fan-out, and updates membership", async () => {
    const firstIds = Array.from({ length: 30 }, (_, index) => 9001 + index);
    await capturePage1Topics(env, { generatedAt: 1, items: items(firstIds) }, true);

    const cursor = await env.DB.prepare(
      "SELECT value FROM cursor WHERE name = 'topic_launch_seeded'"
    ).first<{ value: number }>();
    expect(cursor?.value).toBe(1);

    const firstRow = await env.DB.prepare(
      "SELECT is_page1, suppress_fanout FROM story_page1 WHERE story_id = 9001"
    ).first<{ is_page1: number; suppress_fanout: number }>();
    expect(firstRow).toMatchObject({ is_page1: 1, suppress_fanout: 1 });

    const firstQueue = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM topic_classify_queue"
    ).first<{ n: number }>();
    expect(firstQueue?.n).toBe(30);

    const secondIds = [9001, ...Array.from({ length: 29 }, (_, index) => 9003 + index)];
    await capturePage1Topics(env, { generatedAt: 2, items: items(secondIds) }, true);

    const membership = await env.DB.prepare(
      `SELECT story_id, is_page1, suppress_fanout, fanout_enqueued_at
         FROM story_page1 WHERE story_id IN (9001, 9002, 9003, 9031) ORDER BY story_id`
    ).all<{
      story_id: number;
      is_page1: number;
      suppress_fanout: number;
      fanout_enqueued_at: number | null;
    }>();

    expect(membership.results).toHaveLength(4);
    expect(membership.results?.[0]).toMatchObject({
      story_id: 9001,
      is_page1: 1,
      suppress_fanout: 1
    });
    expect(membership.results?.[1]).toMatchObject({ story_id: 9002, is_page1: 0 });
    expect(membership.results?.[1]?.fanout_enqueued_at).toEqual(expect.any(Number));
    expect(membership.results?.[2]).toMatchObject({
      story_id: 9003,
      is_page1: 1,
      suppress_fanout: 1
    });
    expect(membership.results?.[3]).toMatchObject({
      story_id: 9031,
      is_page1: 1,
      suppress_fanout: 0
    });

    const queueAfter = await env.DB.prepare(
      "SELECT story_id FROM topic_classify_queue ORDER BY story_id"
    ).all<{ story_id: number }>();
    expect(queueAfter.results).toHaveLength(30);
    expect(queueAfter.results?.some((row) => row.story_id === 9002)).toBe(false);
    expect(queueAfter.results?.some((row) => row.story_id === 9031)).toBe(true);
  });

  it("does not abandon stories missing from a partial snapshot", async () => {
    const fullIds = Array.from({ length: 30 }, (_, index) => 9201 + index);
    await capturePage1Topics(env, { generatedAt: 1, items: items(fullIds) }, true);

    const partialIds = fullIds.filter((id) => id !== 9202);
    await capturePage1Topics(env, { generatedAt: 2, items: items(partialIds) }, true);

    const missing = await env.DB.prepare(
      "SELECT is_page1, fanout_enqueued_at FROM story_page1 WHERE story_id = 9202"
    ).first<{ is_page1: number; fanout_enqueued_at: number | null }>();
    expect(missing).toMatchObject({ is_page1: 1, fanout_enqueued_at: null });
  });

  it("does not set the launch cursor on a partial page", async () => {
    await capturePage1Topics(env, { generatedAt: 1, items: items([9101, 9102]) }, true);

    const firstCursor = await env.DB.prepare(
      "SELECT value FROM cursor WHERE name = 'topic_launch_seeded'"
    ).first();
    expect(firstCursor).toBeNull();

    await capturePage1Topics(env, { generatedAt: 2, items: items([9101, 9102, 9103]) }, true);

    const secondCursor = await env.DB.prepare(
      "SELECT value FROM cursor WHERE name = 'topic_launch_seeded'"
    ).first();
    expect(secondCursor).toBeNull();

    const rows = await env.DB.prepare(
      "SELECT story_id, suppress_fanout FROM story_page1 ORDER BY story_id"
    ).all<{ story_id: number; suppress_fanout: number }>();
    expect(rows.results).toEqual([
      { story_id: 9101, suppress_fanout: 1 },
      { story_id: 9102, suppress_fanout: 1 },
      { story_id: 9103, suppress_fanout: 1 }
    ]);
  });
});
