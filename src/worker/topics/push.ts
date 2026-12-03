import type { Env } from "../../shared/env";
import { DEFAULT_PREFERENCES } from "../../shared/prefs";
import type { TopicConfig } from "../../shared/topics";
import { enqueuePush } from "../../ticker/push";
import { alert } from "../../shared/alert";
import { errorMessage, log } from "../../shared/log";

interface DigestRow {
  id: number;
  username: string;
  story_count: number;
  push_attempts: number;
}

interface ItemRow {
  topic_label: string | null;
  story_title: string | null;
}

function backoffSeconds(attempts: number, config: TopicConfig): number {
  return Math.min(
    config.backoffMaxSeconds,
    config.backoffBaseSeconds * 2 ** Math.max(0, attempts - 1)
  );
}

export async function runTopicPush(env: Env, config: TopicConfig): Promise<void> {
  if (!config.enabled) {
    return;
  }

  const now = Math.floor(Date.now() / 1000);

  await env.DB.prepare(
    `UPDATE topic_digests
        SET push_state = 'suppressed', push_handled_at = ?
      WHERE push_state IN ('pending', 'failed')
        AND story_count > 0
        AND push_handled_at IS NULL
        AND (read_at IS NOT NULL OR dismissed_at IS NOT NULL OR deleted_at IS NOT NULL)`
  )
    .bind(now)
    .run();

  const due = await env.DB.prepare(
    `SELECT id, username, story_count, push_attempts
       FROM topic_digests
      WHERE push_state IN ('pending', 'failed')
        AND story_count > 0
        AND read_at IS NULL
        AND dismissed_at IS NULL
        AND deleted_at IS NULL
        AND push_attempts < ?
        AND next_push_attempt_at <= ?
      ORDER BY next_push_attempt_at, id
      LIMIT ?`
  )
    .bind(config.pushMaxAttempts, now, config.pushPerTick)
    .all<DigestRow>();

  for (const row of due.results ?? []) {
    try {
      const items = await env.DB.prepare(
        "SELECT topic_label, story_title FROM topic_digest_items WHERE digest_id = ? ORDER BY rank"
      )
        .bind(row.id)
        .all<ItemRow>();
      const labels = [
        ...new Set(
          (items.results ?? [])
            .map((item) => item.topic_label)
            .filter((label): label is string => Boolean(label))
        )
      ];
      const storyTitles = (items.results ?? [])
        .map((item) => item.story_title)
        .filter((title): title is string => Boolean(title));
      const suffix =
        labels.length > 0
          ? ` in ${labels.slice(0, 2).join(", ")}${labels.length > 2 ? ` +${labels.length - 2}` : ""}`
          : "";
      const title = `${row.story_count} new ${row.story_count === 1 ? "story" : "stories"}${suffix}`;
      const body = storyTitles.slice(0, 3).join(" · ") || undefined;

      const status = await enqueuePush(env, {
        username: row.username,
        notificationId: 0,
        commentId: 0,
        storyId: null,
        author: "",
        storyTitle: null,
        snippet: null,
        prefs: DEFAULT_PREFERENCES,
        now,
        kind: "topic",
        digestId: row.id,
        count: row.story_count,
        title,
        body,
        pushHourlyLimit: config.pushHourlyLimit
      });

      const attempts = row.push_attempts + (status === "failed" ? 1 : 0);
      const exhausted = status === "failed" && attempts >= config.pushMaxAttempts;
      const terminal = status !== "failed" || exhausted;
      const state =
        status === "enqueued"
          ? "queued"
          : status === "failed"
            ? exhausted
              ? "exhausted"
              : "failed"
            : status;

      await env.DB.prepare(
        `UPDATE topic_digests
            SET push_state = ?, push_handled_at = ?, push_attempts = ?, next_push_attempt_at = ?
          WHERE id = ?`
      )
        .bind(
          state,
          terminal ? now : null,
          attempts,
          terminal ? 0 : now + backoffSeconds(attempts, config),
          row.id
        )
        .run();

      if (state === "exhausted") {
        await alert(env, "topic_push_exhausted", {
          digestId: row.id,
          username: row.username,
          attempts
        });
      }

      log("info", "topic_push", {
        digestId: row.id,
        status,
        state,
        attempts
      });
    } catch (error) {
      log("error", "topic_push_failed", {
        digestId: row.id,
        error: errorMessage(error)
      });
    }
  }
}

export async function topicPushIsCurrent(
  env: Env,
  username: string,
  digestId: number
): Promise<boolean> {
  const digest = await env.DB.prepare(
    "SELECT read_at, dismissed_at, deleted_at FROM topic_digests WHERE id = ? AND username = ?"
  )
    .bind(digestId, username)
    .first<{ read_at: number | null; dismissed_at: number | null; deleted_at: number | null }>();

  if (
    !digest ||
    digest.read_at !== null ||
    digest.dismissed_at !== null ||
    digest.deleted_at !== null
  ) {
    return false;
  }

  const subscribed = await env.DB.prepare(
    `SELECT COUNT(*) AS n
       FROM topic_digest_items i
       JOIN topic_subscriptions s
         ON s.username = i.username AND s.topic_id = i.topic_id
      WHERE i.digest_id = ? AND i.username = ?`
  )
    .bind(digestId, username)
    .first<{ n: number }>();

  return (subscribed?.n ?? 0) > 0;
}

export async function suppressTopicPush(
  env: Env,
  username: string,
  digestId: number
): Promise<void> {
  await env.DB.prepare(
    `UPDATE topic_digests
        SET push_state = 'suppressed', push_handled_at = ?
      WHERE id = ? AND username = ? AND push_state = 'queued'`
  )
    .bind(Math.floor(Date.now() / 1000), digestId, username)
    .run();
}
