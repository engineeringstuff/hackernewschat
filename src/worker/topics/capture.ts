import type { Env } from "../../shared/env";
import { log } from "../../shared/log";
import { PAGE_SIZE, type ListSnapshot } from "../../shared/lists";

export async function capturePage1Topics(
  env: Env,
  snapshot: ListSnapshot,
  enabled = env.TOPIC_CLASSIFY_ENABLED === "1"
): Promise<void> {
  if (!enabled) {
    return;
  }
  if (!env.TYPESAFE_API_KEY && env.TOPIC_CLASSIFIER !== "keywords") {
    log("warn", "topic_capture_missing_key", {});
    return;
  }

  const items = snapshot.items.slice(0, PAGE_SIZE).map((item) => ({
    story_id: item.id,
    title: item.title,
    url: item.url ?? null,
    author: item.by ?? null
  }));

  if (items.length === 0) {
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  const fullPage = items.length >= PAGE_SIZE;
  const seeded = await env.DB.prepare(
    "SELECT value FROM cursor WHERE name = 'topic_launch_seeded'"
  ).first<{ value: number }>();
  const launch = !seeded;
  const suppress = launch ? 1 : 0;
  const itemsJson = JSON.stringify(items);
  const idsJson = JSON.stringify(items.map((item) => item.story_id));

  const statements = [
    env.DB.prepare(
      `INSERT OR IGNORE INTO story_page1
         (story_id, first_page1_at, is_page1, title, url, author, suppress_fanout)
       SELECT json_extract(value, '$.story_id'), ?, 1,
              json_extract(value, '$.title'), json_extract(value, '$.url'),
              json_extract(value, '$.author'), ?
         FROM json_each(?)`
    ).bind(now, suppress, itemsJson),
    env.DB.prepare(
      `INSERT OR IGNORE INTO topic_classify_queue (story_id, next_attempt_at, created_at)
       SELECT sp.story_id, ?, ?
         FROM story_page1 sp
         JOIN json_each(?) ids ON json_extract(ids.value, '$') = sp.story_id
        WHERE sp.fanout_enqueued_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM topic_classify_queue q WHERE q.story_id = sp.story_id
          )`
    ).bind(now, now, idsJson),
    env.DB.prepare(
      `UPDATE story_page1
          SET is_page1 = 1
        WHERE story_id IN (SELECT json_extract(value, '$') FROM json_each(?))`
    ).bind(idsJson)
  ];

  if (fullPage) {
    statements.push(
      env.DB.prepare(
        `UPDATE story_page1
            SET is_page1 = 0,
                fanout_enqueued_at = COALESCE(fanout_enqueued_at, ?)
          WHERE is_page1 = 1
            AND story_id NOT IN (SELECT json_extract(value, '$') FROM json_each(?))`
      ).bind(now, idsJson)
    );
  }

  statements.push(
    env.DB.prepare(
      `DELETE FROM topic_classify_queue
        WHERE story_id IN (
          SELECT q.story_id
            FROM topic_classify_queue q
            JOIN story_page1 sp ON sp.story_id = q.story_id
           WHERE sp.is_page1 = 0 AND sp.fanout_enqueued_at IS NOT NULL
        )`
    )
  );

  if (launch) {
    if (fullPage) {
      statements.push(
        env.DB.prepare(
          "INSERT INTO cursor (name, value) VALUES ('topic_launch_seeded', 1) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
        )
      );
    } else {
      log("warn", "topic_capture_partial_launch", { items: items.length });
    }
  }

  await env.DB.batch(statements);
  log("info", "topic_capture", { stories: items.length, launch });
}
