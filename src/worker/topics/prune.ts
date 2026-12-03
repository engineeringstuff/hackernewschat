import type { Env } from "../../shared/env";
import type { TopicConfig } from "../../shared/topics";
import { alert } from "../../shared/alert";
import { errorMessage, log } from "../../shared/log";

const DAY = 86_400;

export async function runTopicPrune(
  env: Env,
  config: TopicConfig,
  now = Math.floor(Date.now() / 1000)
): Promise<void> {
  if (!config.enabled) {
    return;
  }

  const last = await env.DB.prepare(
    "SELECT value FROM cursor WHERE name = 'topic_prune_at'"
  ).first<{ value: number }>();
  if (last && now - last.value < 3_600) {
    return;
  }

  const scoreRetention = Math.max(
    30 * DAY,
    config.pendingMaxAgeSeconds + config.digestWindowSeconds
  );

  try {
    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM topic_pending
          WHERE rowid IN (
            SELECT rowid FROM topic_pending WHERE enqueued_at < ? LIMIT ?
          )`
      ).bind(now - config.pendingMaxAgeSeconds, config.pruneBatch),
      env.DB.prepare(
        `DELETE FROM topic_pending
          WHERE rowid IN (
            SELECT p.rowid FROM topic_pending p
             WHERE NOT EXISTS (
               SELECT 1 FROM claims c
                WHERE c.username = p.username AND c.verified_at IS NOT NULL
             )
             LIMIT ?
          )`
      ).bind(config.pruneBatch),
      env.DB.prepare(
        `DELETE FROM topic_digests
          WHERE id IN (
            SELECT id FROM topic_digests
             WHERE story_count = 0 AND created_at < ?
             LIMIT ?
          )`
      ).bind(now - 300, config.pruneBatch),
      env.DB.prepare(
        `DELETE FROM topic_digest_items
          WHERE digest_id IN (
            SELECT id FROM topic_digests WHERE created_at < ? LIMIT ?
          )`
      ).bind(now - config.digestRetentionSeconds, config.pruneBatch),
      env.DB.prepare(
        `DELETE FROM topic_digests
          WHERE id IN (
            SELECT id FROM topic_digests WHERE created_at < ? LIMIT ?
          )`
      ).bind(now - config.digestRetentionSeconds, config.pruneBatch),
      env.DB.prepare(
        `DELETE FROM topic_notified
          WHERE rowid IN (
            SELECT rowid FROM topic_notified WHERE notified_at < ? LIMIT ?
          )`
      ).bind(now - config.notifiedRetentionSeconds, config.pruneBatch),
      env.DB.prepare(
        `DELETE FROM topic_dlq
          WHERE id IN (
            SELECT id FROM topic_dlq WHERE created_at < ? LIMIT ?
          )`
      ).bind(now - config.dlqRetentionSeconds, config.pruneBatch),
      env.DB.prepare("DELETE FROM topic_flush_leases WHERE lease_until < ?").bind(now),
      env.DB.prepare("DELETE FROM topic_jev_usage WHERE day < ?").bind(
        new Date((now - 90 * DAY) * 1000).toISOString().slice(0, 10)
      ),
      env.DB.prepare(
        `DELETE FROM topic_classification_failures
          WHERE rowid IN (
            SELECT rowid FROM topic_classification_failures
             WHERE (terminal_at IS NOT NULL AND terminal_at < ?)
                OR (terminal_at IS NULL AND next_attempt_at < ?)
             LIMIT ?
          )`
      ).bind(now - 30 * DAY, now - 30 * DAY, config.pruneBatch),
      env.DB.prepare(
        `DELETE FROM story_topic_scores
          WHERE rowid IN (
            SELECT s.rowid
              FROM story_topic_scores s
              JOIN story_page1 sp ON sp.story_id = s.story_id
             WHERE sp.is_page1 = 0
               AND NOT EXISTS (
                 SELECT 1 FROM topic_pending p WHERE p.story_id = s.story_id
               )
               AND sp.first_page1_at < ?
             LIMIT ?
          )`
      ).bind(now - scoreRetention, config.pruneBatch),
      env.DB.prepare(
        "INSERT INTO cursor (name, value) VALUES ('topic_prune_at', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
      ).bind(now)
    ]);

    log("info", "topic_prune", { at: now });
  } catch (error) {
    await alert(env, "topic_prune_failed", { error: errorMessage(error) });
  }
}
