import type { Env } from "../shared/env";

const EVENTS = new Set(["meta_poll", "full_check", "new_comment_age"]);
const BUCKETS = new Set([
  "lt100",
  "lt250",
  "lt500",
  "lt1000",
  "lt3000",
  "lt10000",
  "lt60000",
  "lt180000",
  "lt300000",
  "gte300000"
]);

export interface LiveMetricEvent {
  event: string;
  bucket: string;
  count?: number;
}

export async function recordLiveMetrics(
  env: Env,
  events: LiveMetricEvent[],
  now = new Date()
): Promise<number> {
  const day = now.toISOString().slice(0, 10);
  const counts = new Map<string, number>();

  for (const event of events.slice(0, 50)) {
    if (
      !event ||
      typeof event !== "object" ||
      !EVENTS.has(event.event) ||
      !BUCKETS.has(event.bucket) ||
      !Number.isSafeInteger(event.count ?? 1) ||
      (event.count ?? 1) < 1
    ) {
      continue;
    }
    const key = `${event.event}\u0000${event.bucket}`;
    counts.set(key, Math.min(1000, (counts.get(key) ?? 0) + (event.count ?? 1)));
  }

  if (counts.size === 0) {
    return 0;
  }

  await env.DB.batch(
    [...counts.entries()].map(([key, count]) => {
      const [event, bucket] = key.split("\u0000");
      return env.DB.prepare(
        `INSERT INTO live_metrics (day, event, bucket, count)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(day, event, bucket) DO UPDATE SET count = count + excluded.count`
      ).bind(day, event, bucket, count);
    })
  );

  return counts.size;
}
