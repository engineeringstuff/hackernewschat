import type { Env } from "../../shared/env";
import { TOPICS, type TopicConfig, type TopicDefinition } from "../../shared/topics";
import { errorMessage, log } from "../../shared/log";

interface FanoutRow {
  story_id: number;
  topic_id: string;
  score: number;
  cursor_username: string;
  attempts: number;
  is_page1: number;
  suppress_fanout: number;
  title: string;
  url: string | null;
  author: string | null;
}

function backoffSeconds(attempts: number, config: TopicConfig): number {
  return Math.min(
    config.backoffMaxSeconds,
    config.backoffBaseSeconds * 2 ** Math.max(0, attempts - 1)
  );
}

export async function runTopicFanout(
  env: Env,
  config: TopicConfig,
  topics: readonly TopicDefinition[] = TOPICS
): Promise<void> {
  if (!config.enabled || topics.length === 0) {
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  const current = new Set(topics.map((topic) => topic.id));
  const due = await env.DB.prepare(
    `SELECT f.story_id, f.topic_id, f.score, f.cursor_username, f.attempts,
            sp.is_page1, sp.suppress_fanout, sp.title, sp.url, sp.author
       FROM topic_fanout f
       JOIN story_page1 sp ON sp.story_id = f.story_id
      WHERE f.next_attempt_at <= ?
      ORDER BY f.next_attempt_at, f.story_id, f.topic_id
      LIMIT ?`
  )
    .bind(now, config.fanoutRowsPerTick)
    .all<FanoutRow>();

  let recipientsLeft = config.fanoutRecipientsPerTick;

  for (const row of due.results ?? []) {
    if (recipientsLeft <= 0) {
      break;
    }

    if (row.is_page1 !== 1 || row.suppress_fanout === 1 || !current.has(row.topic_id)) {
      await env.DB.prepare("DELETE FROM topic_fanout WHERE story_id = ? AND topic_id = ?")
        .bind(row.story_id, row.topic_id)
        .run();
      continue;
    }

    const limit = Math.min(config.fanoutChunkSize, recipientsLeft);
    const chunk = await env.DB.prepare(
      `SELECT c.username
         FROM topic_subscriptions ts
         JOIN claims c ON c.username = ts.username AND c.verified_at IS NOT NULL
        WHERE ts.topic_id = ?
          AND c.username > ?
          AND NOT EXISTS (
            SELECT 1 FROM topic_notified n
             WHERE n.username = c.username AND n.story_id = ?
          )
        ORDER BY c.username ASC
        LIMIT ?`
    )
      .bind(row.topic_id, row.cursor_username, row.story_id, limit)
      .all<{ username: string }>();

    const users = chunk.results ?? [];
    if (users.length === 0) {
      await env.DB.prepare("DELETE FROM topic_fanout WHERE story_id = ? AND topic_id = ?")
        .bind(row.story_id, row.topic_id)
        .run();
      continue;
    }

    const usersJson = JSON.stringify(users.map((user) => ({ username: user.username })));
    const last = users[users.length - 1]?.username ?? row.cursor_username;
    const statements = [
      env.DB.prepare(
        `INSERT OR IGNORE INTO topic_pending
           (username, story_id, topic_id, score, story_title, story_url, story_author, enqueued_at)
         SELECT c.username, ?, ?, ?, ?, ?, ?, ?
           FROM claims c
           JOIN json_each(?) u ON json_extract(u.value, '$.username') = c.username
          WHERE c.verified_at IS NOT NULL`
      ).bind(row.story_id, row.topic_id, row.score, row.title, row.url, row.author, now, usersJson),
      env.DB.prepare(
        `UPDATE topic_pending
            SET topic_id = ?, score = ?, story_title = ?, story_url = ?, story_author = ?,
                deferred_until = NULL
          WHERE story_id = ?
            AND username IN (SELECT json_extract(value, '$.username') FROM json_each(?))
            AND (
              score < ?
              OR (score = ? AND topic_id > ?)
            )`
      ).bind(
        row.topic_id,
        row.score,
        row.title,
        row.url,
        row.author,
        row.story_id,
        usersJson,
        row.score,
        row.score,
        row.topic_id
      ),
      env.DB.prepare(
        `INSERT INTO topic_flush_due (username, due_at)
         SELECT p.username,
                CASE WHEN COUNT(*) >= ?
                     THEN MAX(
                       ?,
                       COALESCE((
                         SELECT MAX(d.created_at) + ?
                           FROM topic_digests d
                          WHERE d.username = p.username AND d.story_count > 0
                       ), 0)
                     )
                     ELSE ? END
           FROM topic_pending p
          WHERE p.username IN (SELECT json_extract(value, '$.username') FROM json_each(?))
          GROUP BY p.username
         ON CONFLICT(username) DO UPDATE SET due_at = MIN(topic_flush_due.due_at, excluded.due_at)`
      ).bind(
        config.digestMaxStories,
        now,
        config.digestMinGapSeconds,
        now + config.digestWindowSeconds,
        usersJson
      ),
      users.length < limit
        ? env.DB.prepare("DELETE FROM topic_fanout WHERE story_id = ? AND topic_id = ?").bind(
            row.story_id,
            row.topic_id
          )
        : env.DB.prepare(
            "UPDATE topic_fanout SET cursor_username = ?, next_attempt_at = ? WHERE story_id = ? AND topic_id = ?"
          ).bind(last, now + config.fanoutIntervalSeconds, row.story_id, row.topic_id)
    ];

    try {
      await env.DB.batch(statements);
      recipientsLeft -= users.length;
    } catch (error) {
      const attempts = row.attempts + 1;
      const terminal = attempts >= config.fanoutMaxAttempts;
      log("error", "topic_fanout_failed", {
        storyId: row.story_id,
        topicId: row.topic_id,
        attempts,
        error: errorMessage(error)
      });

      if (terminal) {
        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO topic_dlq
               (story_id, topic_id, username, payload, attempts, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).bind(
            row.story_id,
            row.topic_id,
            last,
            JSON.stringify({ cursor: last, error: errorMessage(error) }),
            attempts,
            now
          ),
          env.DB.prepare("DELETE FROM topic_fanout WHERE story_id = ? AND topic_id = ?").bind(
            row.story_id,
            row.topic_id
          )
        ]);
      } else {
        await env.DB.prepare(
          "UPDATE topic_fanout SET attempts = ?, next_attempt_at = ? WHERE story_id = ? AND topic_id = ?"
        )
          .bind(attempts, now + backoffSeconds(attempts, config), row.story_id, row.topic_id)
          .run();
      }
    }
  }
}
