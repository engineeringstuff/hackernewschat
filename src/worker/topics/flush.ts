import type { Env } from "../../shared/env";
import { parsePreferences } from "../../shared/prefs";
import {
  TOPIC_MODEL,
  TOPICS,
  topicNotifyThreshold,
  type TopicConfig,
  type TopicDefinition
} from "../../shared/topics";
import { alert } from "../../shared/alert";
import { errorMessage, log } from "../../shared/log";

interface PendingRow {
  story_id: number;
  topic_id: string;
  score: number;
  story_title: string | null;
  story_url: string | null;
  story_author: string | null;
  enqueued_at: number;
}

interface EligibleRow {
  story_id: number;
  topic_id: string;
  score: number;
  story_title: string | null;
  story_url: string | null;
  story_author: string | null;
  enqueued_at: number;
}

interface TopicScoreRow {
  story_id: number;
  topic_id: string;
  topic_revision: string;
  model: string;
}

interface DigestItem {
  story_id: number;
  topic_id: string;
  topic_label: string;
  score: number;
  story_title: string | null;
  story_url: string | null;
  story_author: string | null;
  rank: number;
}

function topicsJson(topics: readonly TopicDefinition[], config: TopicConfig): string {
  return JSON.stringify(
    topics.map((topic) => ({
      id: topic.id,
      revision: topic.revision,
      model: TOPIC_MODEL,
      notifyThreshold: topicNotifyThreshold(topic, config)
    }))
  );
}

async function acquireLease(
  env: Env,
  username: string,
  now: number,
  config: TopicConfig
): Promise<boolean> {
  const row = await env.DB.prepare(
    `INSERT INTO topic_flush_leases (username, lease_until) VALUES (?, ?)
     ON CONFLICT(username) DO UPDATE SET lease_until = excluded.lease_until
      WHERE topic_flush_leases.lease_until < ?
     RETURNING username`
  )
    .bind(username, now + config.flushLeaseSeconds, now)
    .first<{ username: string }>();

  return Boolean(row);
}

async function flushUser(
  env: Env,
  config: TopicConfig,
  topics: readonly TopicDefinition[],
  username: string,
  now: number
): Promise<void> {
  const claim = await env.DB.prepare(
    "SELECT prefs_json FROM claims WHERE username = ? AND verified_at IS NOT NULL"
  )
    .bind(username)
    .first<{ prefs_json: string }>();

  if (!claim) {
    await env.DB.prepare("DELETE FROM topic_pending WHERE username = ?").bind(username).run();
    return;
  }

  const recentDigest = await env.DB.prepare(
    `SELECT MAX(created_at) AS last_at,
            SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) AS recent_count
       FROM topic_digests
      WHERE username = ? AND story_count > 0`
  )
    .bind(now - 86_400, username)
    .first<{ last_at: number | null; recent_count: number | null }>();

  if (recentDigest?.last_at && now - recentDigest.last_at < config.digestMinGapSeconds) {
    return;
  }
  if ((recentDigest?.recent_count ?? 0) >= config.digestDailyLimit) {
    return;
  }

  const mutes = new Set(parsePreferences(claim.prefs_json).mutes);
  const topicById = new Map(topics.map((topic) => [topic.id, topic]));
  const nowMinusMaxAge = now - config.pendingMaxAgeSeconds;

  const scannedRows = await env.DB.prepare(
    `SELECT story_id, topic_id, score, story_title, story_url, story_author, enqueued_at
       FROM topic_pending
      WHERE username = ?
        AND enqueued_at >= ?
        AND (deferred_until IS NULL OR deferred_until <= ?)
      ORDER BY enqueued_at ASC
      LIMIT ?`
  )
    .bind(username, nowMinusMaxAge, now, config.flushScanLimit)
    .all<PendingRow>();

  const scanned = scannedRows.results ?? [];
  if (scanned.length === 0) {
    return;
  }

  const scannedIds = [...new Set(scanned.map((row) => row.story_id))];
  const scannedJson = JSON.stringify(scannedIds);

  const [notifiedRows, subscriptionRows, scoreRows, eligibleRows] = await Promise.all([
    env.DB.prepare(
      `SELECT story_id FROM topic_notified
        WHERE username = ? AND story_id IN (SELECT json_extract(value, '$') FROM json_each(?))
       UNION
       SELECT story_id FROM topic_digest_items
        WHERE username = ? AND story_id IN (SELECT json_extract(value, '$') FROM json_each(?))`
    )
      .bind(username, scannedJson, username, scannedJson)
      .all<{ story_id: number }>(),
    env.DB.prepare("SELECT topic_id FROM topic_subscriptions WHERE username = ?")
      .bind(username)
      .all<{ topic_id: string }>(),
    env.DB.prepare(
      `SELECT s.story_id, s.topic_id, s.topic_revision, s.model
         FROM story_topic_scores s
         JOIN topic_subscriptions ts
           ON ts.username = ? AND ts.topic_id = s.topic_id
        WHERE s.story_id IN (SELECT json_extract(value, '$') FROM json_each(?))`
    )
      .bind(username, scannedJson)
      .all<TopicScoreRow>(),
    env.DB.prepare(
      `SELECT s.story_id, s.topic_id, s.score, p.story_title, p.story_url, p.story_author,
              p.enqueued_at
         FROM topic_pending p
         JOIN story_topic_scores s ON s.story_id = p.story_id
         JOIN json_each(?) t
           ON json_extract(t.value, '$.id') = s.topic_id
          AND json_extract(t.value, '$.revision') = s.topic_revision
          AND json_extract(t.value, '$.model') = s.model
          AND s.score >= json_extract(t.value, '$.notifyThreshold')
         JOIN topic_subscriptions ts
           ON ts.username = p.username AND ts.topic_id = s.topic_id
        WHERE p.username = ?
          AND p.story_id IN (SELECT json_extract(value, '$') FROM json_each(?))
          AND p.enqueued_at >= ?
          AND (p.deferred_until IS NULL OR p.deferred_until <= ?)
          AND NOT EXISTS (
            SELECT 1 FROM topic_notified n
             WHERE n.username = p.username AND n.story_id = p.story_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM topic_digest_items di
             WHERE di.username = p.username AND di.story_id = p.story_id
          )
        ORDER BY p.enqueued_at ASC, s.score DESC, p.story_id ASC, s.topic_id ASC`
    )
      .bind(topicsJson(topics, config), username, scannedJson, nowMinusMaxAge, now)
      .all<EligibleRow>()
  ]);

  const notified = new Set((notifiedRows.results ?? []).map((row) => row.story_id));
  const subscriptions = new Set((subscriptionRows.results ?? []).map((row) => row.topic_id));
  const scoresByStory = new Map<number, TopicScoreRow[]>();
  for (const row of scoreRows.results ?? []) {
    const list = scoresByStory.get(row.story_id) ?? [];
    list.push(row);
    scoresByStory.set(row.story_id, list);
  }

  const seen = new Set<number>();
  const survivors: DigestItem[] = [];
  for (const row of eligibleRows.results ?? []) {
    if (survivors.length >= config.digestMaxStories) {
      break;
    }
    if (seen.has(row.story_id) || mutes.has(row.story_author ?? "")) {
      continue;
    }
    const topic = topicById.get(row.topic_id);
    if (!topic) {
      continue;
    }
    seen.add(row.story_id);
    survivors.push({
      story_id: row.story_id,
      topic_id: row.topic_id,
      topic_label: topic.label,
      score: row.score,
      story_title: row.story_title,
      story_url: row.story_url,
      story_author: row.story_author,
      rank: survivors.length
    });
  }

  const survivorIds = new Set(survivors.map((item) => item.story_id));
  const eligibleIds = new Set((eligibleRows.results ?? []).map((row) => row.story_id));
  const rejected = new Set<number>();
  const deferred = new Set<number>();

  for (const row of scanned) {
    if (survivorIds.has(row.story_id)) {
      continue;
    }
    if (notified.has(row.story_id) || mutes.has(row.story_author ?? "")) {
      rejected.add(row.story_id);
      continue;
    }
    if (eligibleIds.has(row.story_id)) {
      // Eligible but beyond this window's cap: leave the pending row for the next window.
      continue;
    }

    const scores = scoresByStory.get(row.story_id) ?? [];
    const current = scores.filter((score) => {
      const topic = topicById.get(score.topic_id);
      return topic && score.topic_revision === topic.revision && score.model === TOPIC_MODEL;
    });
    const stale = scores.filter((score) => {
      const topic = topicById.get(score.topic_id);
      return topic && (score.topic_revision !== topic.revision || score.model !== TOPIC_MODEL);
    });

    if (stale.length > 0) {
      deferred.add(row.story_id);
    } else if (current.length === 0) {
      if (subscriptions.has(row.topic_id) && topicById.has(row.topic_id)) {
        deferred.add(row.story_id);
      } else {
        rejected.add(row.story_id);
      }
    } else {
      rejected.add(row.story_id);
    }
  }

  const windowStart = Math.floor(now / config.digestWindowSeconds) * config.digestWindowSeconds;
  const rejectedJson = JSON.stringify([...rejected]);
  const deferredJson = JSON.stringify([...deferred]);
  const statements: D1PreparedStatement[] = [];

  if (survivors.length > 0) {
    const survivorsJson = JSON.stringify(survivors);
    statements.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO topic_digests
           (username, window_start, story_count, created_at, push_state, next_push_attempt_at)
         SELECT ?, ?, 0, ?, 'pending', ?
          WHERE EXISTS (
            SELECT 1 FROM claims WHERE username = ? AND verified_at IS NOT NULL
          )`
      ).bind(username, windowStart, now, now, username),
      env.DB.prepare(
        `INSERT OR IGNORE INTO topic_digest_items
           (digest_id, username, story_id, topic_id, topic_label, score,
            story_title, story_url, story_author, rank)
         SELECT d.id, ?, json_extract(v.value, '$.story_id'), json_extract(v.value, '$.topic_id'),
                json_extract(v.value, '$.topic_label'), json_extract(v.value, '$.score'),
                json_extract(v.value, '$.story_title'), json_extract(v.value, '$.story_url'),
                json_extract(v.value, '$.story_author'), json_extract(v.value, '$.rank')
           FROM topic_digests d, json_each(?) v
          WHERE d.username = ?
            AND d.window_start = ?
            AND d.story_count = 0
            AND EXISTS (
              SELECT 1 FROM claims WHERE username = ? AND verified_at IS NOT NULL
            )`
      ).bind(username, survivorsJson, username, windowStart, username),
      env.DB.prepare(
        `UPDATE topic_digests
            SET story_count = (
              SELECT COUNT(*) FROM topic_digest_items WHERE digest_id = topic_digests.id
            )
          WHERE username = ? AND window_start = ?`
      ).bind(username, windowStart),
      env.DB.prepare(
        `INSERT OR IGNORE INTO topic_notified (username, story_id, notified_at)
         SELECT ?, i.story_id, ?
           FROM topic_digest_items i
           JOIN topic_digests d ON d.id = i.digest_id
          WHERE d.username = ?
            AND d.window_start = ?
            AND EXISTS (
              SELECT 1 FROM claims WHERE username = ? AND verified_at IS NOT NULL
            )`
      ).bind(username, now, username, windowStart, username),
      env.DB.prepare(
        `DELETE FROM topic_pending
          WHERE username = ?
            AND story_id IN (
              SELECT story_id FROM topic_digest_items
               WHERE digest_id = (
                 SELECT id FROM topic_digests WHERE username = ? AND window_start = ?
               )
            )`
      ).bind(username, username, windowStart)
    );
  }

  if (rejected.size > 0) {
    statements.push(
      env.DB.prepare(
        `DELETE FROM topic_pending
          WHERE username = ?
            AND story_id IN (SELECT json_extract(value, '$') FROM json_each(?))`
      ).bind(username, rejectedJson)
    );
  }

  if (deferred.size > 0) {
    statements.push(
      env.DB.prepare(
        `UPDATE topic_pending
            SET deferred_until = ?
          WHERE username = ?
            AND story_id IN (SELECT json_extract(value, '$') FROM json_each(?))`
      ).bind(now + config.pendingDeferSeconds, username, deferredJson)
    );
  }

  if (statements.length > 0) {
    await env.DB.batch(statements);
  }

  log("info", "topic_flush", {
    username,
    scanned: scanned.length,
    survivors: survivors.length,
    rejected: rejected.size,
    deferred: deferred.size
  });
}

async function reconcileDueUsers(env: Env, config: TopicConfig, now: number): Promise<string[]> {
  const existing = await env.DB.prepare("SELECT 1 AS present FROM topic_flush_due LIMIT 1").first<{
    present: number;
  }>();
  if (existing) {
    return [];
  }

  const windowStart = Math.floor(now / config.digestWindowSeconds) * config.digestWindowSeconds;
  const due = await env.DB.prepare(
    `SELECT p.username
       FROM topic_pending p
       JOIN claims c ON c.username = p.username AND c.verified_at IS NOT NULL
      WHERE p.enqueued_at >= ?
        AND (p.deferred_until IS NULL OR p.deferred_until <= ?)
        AND NOT EXISTS (
          SELECT 1 FROM topic_digests d
           WHERE d.username = p.username
             AND d.story_count > 0
             AND (d.window_start = ? OR d.created_at > ?)
        )
        AND NOT EXISTS (
          SELECT 1 FROM topic_digests d2
           WHERE d2.username = p.username AND d2.created_at > ?
           GROUP BY d2.username
          HAVING COUNT(*) >= ?
        )
      GROUP BY p.username
     HAVING MIN(p.enqueued_at) <= ? OR COUNT(*) >= ?
      ORDER BY MIN(p.enqueued_at)
      LIMIT ?`
  )
    .bind(
      now - config.pendingMaxAgeSeconds,
      now,
      windowStart,
      now - config.digestMinGapSeconds,
      now - 86_400,
      config.digestDailyLimit,
      now - config.digestWindowSeconds,
      config.digestMaxStories,
      config.flushUsersPerTick
    )
    .all<{ username: string }>();

  const usernames = (due.results ?? []).map((row) => row.username);
  if (usernames.length > 0) {
    await env.DB.batch(
      usernames.map((username) =>
        env.DB.prepare(
          `INSERT INTO topic_flush_due (username, due_at) VALUES (?, ?)
           ON CONFLICT(username) DO UPDATE SET due_at = MIN(topic_flush_due.due_at, excluded.due_at)`
        ).bind(username, now)
      )
    );
  }

  return usernames;
}

async function rescheduleDue(
  env: Env,
  config: TopicConfig,
  username: string,
  now: number
): Promise<void> {
  const pending = await env.DB.prepare(
    `SELECT MIN(enqueued_at) AS first_at, COUNT(*) AS n,
            MIN(CASE WHEN deferred_until IS NOT NULL THEN deferred_until END) AS deferred_at
       FROM topic_pending
      WHERE username = ? AND enqueued_at >= ?`
  )
    .bind(username, now - config.pendingMaxAgeSeconds)
    .first<{ first_at: number | null; n: number; deferred_at: number | null }>();

  if (!pending || pending.n === 0 || pending.first_at === null) {
    await env.DB.prepare("DELETE FROM topic_flush_due WHERE username = ?").bind(username).run();
    return;
  }

  const digest = await env.DB.prepare(
    `SELECT MAX(created_at) AS last_at,
            SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) AS recent_count
       FROM topic_digests WHERE username = ? AND story_count > 0`
  )
    .bind(now - 86_400, username)
    .first<{ last_at: number | null; recent_count: number | null }>();

  const windowDue = pending.first_at + config.digestWindowSeconds;
  const countDue =
    pending.n >= config.digestMaxStories ? now + config.pendingDeferSeconds : windowDue;
  const gapDue = digest?.last_at ? digest.last_at + config.digestMinGapSeconds : 0;
  const dailyDue = (digest?.recent_count ?? 0) >= config.digestDailyLimit ? now + 3_600 : 0;
  const deferredDue = pending.deferred_at ?? 0;
  const next = Math.max(now + 1, countDue, gapDue, dailyDue, deferredDue);

  await env.DB.prepare(
    `INSERT INTO topic_flush_due (username, due_at) VALUES (?, ?)
     ON CONFLICT(username) DO UPDATE SET due_at = excluded.due_at`
  )
    .bind(username, next)
    .run();
}

export async function runTopicFlush(
  env: Env,
  config: TopicConfig,
  topics: readonly TopicDefinition[] = TOPICS
): Promise<void> {
  if (!config.enabled || topics.length === 0) {
    return;
  }

  const now = Math.floor(Date.now() / 1000);

  const due = await env.DB.prepare(
    "SELECT username FROM topic_flush_due WHERE due_at <= ? ORDER BY due_at LIMIT ?"
  )
    .bind(now, config.flushUsersPerTick)
    .all<{ username: string }>();
  const users =
    due.results && due.results.length > 0
      ? due.results.map((row) => row.username)
      : await reconcileDueUsers(env, config, now);

  for (const username of users) {
    const acquired = await acquireLease(env, username, now, config);
    if (!acquired) {
      continue;
    }
    let failed = false;
    try {
      await flushUser(env, config, topics, username, now);
    } catch (error) {
      failed = true;
      await alert(env, "topic_flush_failed", {
        username,
        error: errorMessage(error)
      });
      log("error", "topic_flush_failed", {
        username,
        error: errorMessage(error)
      });
    } finally {
      await env.DB.prepare("DELETE FROM topic_flush_leases WHERE username = ?")
        .bind(username)
        .run();
    }
    if (!failed) {
      await rescheduleDue(env, config, username, now);
    }
  }
}
