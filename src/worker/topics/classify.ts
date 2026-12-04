import type { Env } from "../../shared/env";
import {
  TOPIC_MODEL,
  TOPICS,
  topicNotifyThreshold,
  type TopicConfig,
  type TopicDefinition
} from "../../shared/topics";
import { errorMessage, log } from "../../shared/log";
import { keywordResult } from "../../shared/topic-keywords";
import { classifyStory, shardTopics } from "./jev";

interface StoryRow {
  story_id: number;
  first_page1_at: number;
  is_page1: number;
  suppress_fanout: number;
  fanout_enqueued_at: number | null;
  title: string;
}

interface ScoreRow {
  topic_id: string;
  score: number;
  topic_revision: string;
  model: string;
}

interface FailureRow {
  topic_id: string;
  topic_revision: string;
  model: string;
  attempts: number;
  next_attempt_at: number;
  terminal_at: number | null;
  last_error: string | null;
}

interface ClassifyOutcome {
  requests: number;
  scored: boolean;
}

function cursorIncrement(env: Env, name: string, value: number): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO cursor (name, value) VALUES (?, ?)
     ON CONFLICT(name) DO UPDATE SET value = value + excluded.value`
  ).bind(name, value);
}

function currentTopicsJson(topics: readonly TopicDefinition[], config: TopicConfig): string {
  return JSON.stringify(
    topics.map((topic) => ({
      id: topic.id,
      revision: topic.revision,
      model: TOPIC_MODEL,
      introducedAt: topic.introducedAt,
      notifyThreshold: topicNotifyThreshold(topic, config)
    }))
  );
}

function backoffSeconds(attempts: number, config: TopicConfig): number {
  const base = Math.min(
    config.backoffMaxSeconds,
    config.backoffBaseSeconds * 2 ** Math.max(0, attempts - 1)
  );
  return Math.max(1, Math.round(base * (0.75 + Math.random() * 0.5)));
}

function completionStatements(
  env: Env,
  storyId: number,
  topics: readonly TopicDefinition[],
  config: TopicConfig,
  now: number
): D1PreparedStatement[] {
  const current = currentTopicsJson(topics, config);
  return [
    env.DB.prepare(
      `INSERT INTO topic_fanout
         (story_id, topic_id, score, cursor_username, attempts, next_attempt_at, created_at)
       SELECT sp.story_id, s.topic_id, s.score, '', 0, ?, ?
         FROM story_page1 sp
         JOIN story_topic_scores s ON s.story_id = sp.story_id
         JOIN json_each(?) t
           ON json_extract(t.value, '$.id') = s.topic_id
          AND json_extract(t.value, '$.revision') = s.topic_revision
          AND json_extract(t.value, '$.model') = s.model
          AND s.score >= json_extract(t.value, '$.notifyThreshold')
        WHERE sp.story_id = ?
          AND sp.is_page1 = 1
          AND sp.suppress_fanout = 0
          AND sp.fanout_enqueued_at IS NULL
       ON CONFLICT(story_id, topic_id) DO NOTHING`
    ).bind(now, now, current, storyId),
    env.DB.prepare(
      "UPDATE story_page1 SET fanout_enqueued_at = ? WHERE story_id = ? AND fanout_enqueued_at IS NULL"
    ).bind(now, storyId),
    env.DB.prepare(
      `INSERT INTO topic_dlq
         (story_id, topic_id, username, payload, attempts, created_at)
       SELECT f.story_id, f.topic_id, NULL,
              json_object('topic_id', f.topic_id, 'revision', f.topic_revision,
                          'model', f.model, 'error', f.last_error),
              f.attempts, ?
         FROM topic_classification_failures f
         JOIN json_each(?) t
           ON json_extract(t.value, '$.id') = f.topic_id
          AND json_extract(t.value, '$.revision') = f.topic_revision
          AND json_extract(t.value, '$.model') = f.model
        WHERE f.story_id = ? AND f.terminal_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM topic_dlq d
             WHERE d.story_id = f.story_id
               AND d.topic_id = f.topic_id
               AND json_extract(d.payload, '$.revision') = f.topic_revision
               AND json_extract(d.payload, '$.model') = f.model
          )`
    ).bind(now, current, storyId),
    env.DB.prepare("DELETE FROM topic_classification_failures WHERE story_id = ?").bind(storyId),
    env.DB.prepare("DELETE FROM topic_classify_queue WHERE story_id = ?").bind(storyId)
  ];
}

async function classifyOne(
  env: Env,
  config: TopicConfig,
  topics: readonly TopicDefinition[],
  storyId: number,
  now: number,
  requestsLeft: number
): Promise<ClassifyOutcome> {
  const story = await env.DB.prepare(
    `SELECT story_id, first_page1_at, is_page1, suppress_fanout, fanout_enqueued_at, title
       FROM story_page1 WHERE story_id = ?`
  )
    .bind(storyId)
    .first<StoryRow>();

  if (!story) {
    await env.DB.prepare("DELETE FROM topic_classify_queue WHERE story_id = ?").bind(storyId).run();
    return { requests: 0, scored: false };
  }

  const [scoreResult, failureResult] = await Promise.all([
    env.DB.prepare(
      "SELECT topic_id, score, topic_revision, model FROM story_topic_scores WHERE story_id = ?"
    )
      .bind(storyId)
      .all<ScoreRow>(),
    env.DB.prepare(
      `SELECT topic_id, topic_revision, model, attempts, next_attempt_at, terminal_at, last_error
         FROM topic_classification_failures WHERE story_id = ?`
    )
      .bind(storyId)
      .all<FailureRow>()
  ]);

  const eligible = topics.filter((topic) => topic.introducedAt <= story.first_page1_at);
  const scores = new Set<string>();
  const terminals = new Set<string>();
  const retryAt = new Map<string, number>();
  const attemptsByTopic = new Map<string, number>();

  for (const row of scoreResult.results ?? []) {
    const topic = eligible.find((candidate) => candidate.id === row.topic_id);
    if (topic && row.topic_revision === topic.revision && row.model === TOPIC_MODEL) {
      scores.add(row.topic_id);
    }
  }

  for (const row of failureResult.results ?? []) {
    const topic = eligible.find((candidate) => candidate.id === row.topic_id);
    if (!topic || row.topic_revision !== topic.revision || row.model !== TOPIC_MODEL) {
      continue;
    }
    attemptsByTopic.set(row.topic_id, row.attempts);
    if (row.terminal_at !== null) {
      terminals.add(row.topic_id);
    } else if (row.next_attempt_at > now) {
      retryAt.set(row.topic_id, row.next_attempt_at);
    }
  }
  const dueTopics = eligible.filter(
    (topic) =>
      !scores.has(topic.id) && !terminals.has(topic.id) && (retryAt.get(topic.id) ?? 0) <= now
  );

  const shards = dueTopics.length > 0 ? shardTopics(story.title, dueTopics, config) : [];
  const allowed = Math.min(shards.length, Math.max(0, requestsLeft));
  const topicsToClassify = allowed >= shards.length ? dueTopics : shards.slice(0, allowed).flat();

  const result =
    topicsToClassify.length > 0
      ? env.TOPIC_CLASSIFIER === "keywords"
        ? keywordResult(story.title, topicsToClassify)
        : await classifyStory(env, story.title, topicsToClassify, config)
      : {
          model: TOPIC_MODEL,
          scores: new Map<string, number>(),
          failures: new Map<string, string>(),
          usage: { input_tokens: 0, output_tokens: 0 },
          requests: 0,
          success: false
        };
  const nextScores = new Set(scores);
  const nextTerminals = new Set(terminals);
  const nextRetry = new Map(retryAt);
  const statements: D1PreparedStatement[] = [];

  for (const [topicId, score] of result.scores) {
    const topic = dueTopics.find((candidate) => candidate.id === topicId);
    if (!topic) {
      continue;
    }
    statements.push(
      env.DB.prepare(
        `INSERT INTO story_topic_scores
           (story_id, topic_id, score, model, topic_revision, classified_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(story_id, topic_id) DO UPDATE SET
           score = excluded.score,
           model = excluded.model,
           topic_revision = excluded.topic_revision,
           classified_at = excluded.classified_at`
      ).bind(storyId, topicId, score, TOPIC_MODEL, topic.revision, now),
      env.DB.prepare(
        "DELETE FROM topic_classification_failures WHERE story_id = ? AND topic_id = ?"
      ).bind(storyId, topicId)
    );
    nextScores.add(topicId);
    nextRetry.delete(topicId);
  }

  for (const [topicId, message] of result.failures) {
    const topic = dueTopics.find((candidate) => candidate.id === topicId);
    if (!topic) {
      continue;
    }
    if (message === "circuit_open") {
      nextRetry.set(topicId, now + config.jevCircuitCooldownSeconds);
      continue;
    }
    const attempts = (attemptsByTopic.get(topicId) ?? 0) + 1;
    const terminal = attempts >= config.classifyMaxAttempts;
    const nextAttempt = terminal ? 0 : now + backoffSeconds(attempts, config);
    statements.push(
      env.DB.prepare(
        `INSERT INTO topic_classification_failures
           (story_id, topic_id, topic_revision, model, attempts, next_attempt_at, terminal_at, last_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(story_id, topic_id) DO UPDATE SET
           topic_revision = excluded.topic_revision,
           model = excluded.model,
           attempts = excluded.attempts,
           next_attempt_at = excluded.next_attempt_at,
           terminal_at = excluded.terminal_at,
           last_error = excluded.last_error`
      ).bind(
        storyId,
        topicId,
        topic.revision,
        TOPIC_MODEL,
        attempts,
        nextAttempt,
        terminal ? now : null,
        message
      )
    );
    if (terminal) {
      nextTerminals.add(topicId);
      nextRetry.delete(topicId);
    } else {
      nextRetry.set(topicId, nextAttempt);
    }
  }

  const complete = eligible.every(
    (topic) => nextScores.has(topic.id) || nextTerminals.has(topic.id)
  );

  if (complete) {
    statements.push(...completionStatements(env, storyId, topics, config, now));
  } else {
    const retries = [...nextRetry.values()].filter((value) => value > now);
    const nextAttempt = retries.length > 0 ? Math.min(...retries) : now + config.backoffBaseSeconds;
    statements.push(
      env.DB.prepare(
        "UPDATE topic_classify_queue SET attempts = attempts + 1, next_attempt_at = ? WHERE story_id = ?"
      ).bind(nextAttempt, storyId)
    );
  }

  if (result.requests > 0) {
    const day = new Date(now * 1000).toISOString().slice(0, 10);
    statements.push(
      cursorIncrement(env, "topic_jev_requests", result.requests),
      cursorIncrement(env, "topic_jev_input_tokens", result.usage.input_tokens),
      cursorIncrement(env, "topic_jev_output_tokens", result.usage.output_tokens),
      env.DB.prepare(
        `INSERT INTO topic_jev_usage (day, requests, input_tokens, output_tokens)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(day) DO UPDATE SET
           requests = requests + excluded.requests,
           input_tokens = input_tokens + excluded.input_tokens,
           output_tokens = output_tokens + excluded.output_tokens`
      ).bind(day, result.requests, result.usage.input_tokens, result.usage.output_tokens)
    );
  }
  if (result.success && result.requests > 0) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO cursor (name, value) VALUES ('topic_jev_last_success_at', ?)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value`
      ).bind(now)
    );
  }

  if (statements.length > 0) {
    await env.DB.batch(statements);
  }

  log("info", "topic_classified", {
    storyId,
    due: dueTopics.length,
    scored: result.scores.size,
    failed: result.failures.size,
    complete,
    requests: allowed,
    inputTokens: result.usage.input_tokens,
    outputTokens: result.usage.output_tokens
  });

  return { requests: allowed, scored: result.scores.size > 0 };
}

export async function runTopicClassification(
  env: Env,
  config: TopicConfig,
  topics: readonly TopicDefinition[] = TOPICS,
  deadline?: number
): Promise<void> {
  if (!config.enabled || topics.length === 0) {
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  const due = await env.DB.prepare(
    `SELECT story_id
       FROM topic_classify_queue
      WHERE next_attempt_at <= ?
      ORDER BY next_attempt_at, story_id
      LIMIT ?`
  )
    .bind(now, config.classifyPerTick)
    .all<{ story_id: number }>();

  let requestsLeft = config.jevRequestsPerTick;
  let scoredAny = false;

  for (const row of due.results ?? []) {
    if (requestsLeft <= 0) {
      break;
    }
    if (deadline !== undefined && Date.now() >= deadline) {
      break;
    }
    try {
      const outcome = await classifyOne(env, config, topics, row.story_id, now, requestsLeft);
      requestsLeft -= outcome.requests;
      scoredAny ||= outcome.scored;
    } catch (error) {
      log("error", "topic_classify_failed", {
        storyId: row.story_id,
        error: errorMessage(error)
      });
    }
  }

  if (scoredAny) {
    await env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('topics_revision', 1) ON CONFLICT(name) DO UPDATE SET value = value + 1"
    ).run();
  }
}

export async function reconcileTopicQueue(
  env: Env,
  config: TopicConfig,
  topics: readonly TopicDefinition[] = TOPICS
): Promise<void> {
  if (!config.enabled || topics.length === 0) {
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  const current = currentTopicsJson(topics, config);
  const rows = await env.DB.prepare(
    `SELECT sp.story_id
       FROM story_page1 sp
      WHERE sp.is_page1 = 1
        AND EXISTS (
          SELECT 1
            FROM json_each(?) t
           WHERE json_extract(t.value, '$.introducedAt') <= sp.first_page1_at
             AND NOT EXISTS (
               SELECT 1 FROM story_topic_scores s
                WHERE s.story_id = sp.story_id
                  AND s.topic_id = json_extract(t.value, '$.id')
                  AND s.topic_revision = json_extract(t.value, '$.revision')
                  AND s.model = json_extract(t.value, '$.model')
             )
             AND NOT EXISTS (
               SELECT 1 FROM topic_classification_failures f
                WHERE f.story_id = sp.story_id
                  AND f.topic_id = json_extract(t.value, '$.id')
                  AND f.topic_revision = json_extract(t.value, '$.revision')
                  AND f.model = json_extract(t.value, '$.model')
                  AND f.terminal_at IS NOT NULL
             )
             AND NOT EXISTS (
               SELECT 1 FROM topic_classification_failures f2
                WHERE f2.story_id = sp.story_id
                  AND f2.topic_id = json_extract(t.value, '$.id')
                  AND f2.topic_revision = json_extract(t.value, '$.revision')
                  AND f2.model = json_extract(t.value, '$.model')
                  AND f2.next_attempt_at > ?
             )
        )
      ORDER BY sp.first_page1_at
      LIMIT ?`
  )
    .bind(current, now, config.classifyPerTick)
    .all<{ story_id: number }>();

  const statements = (rows.results ?? []).map((row) =>
    env.DB.prepare(
      `INSERT INTO topic_classify_queue (story_id, next_attempt_at, created_at)
       VALUES (?, ?, ?) ON CONFLICT(story_id) DO NOTHING`
    ).bind(row.story_id, now, now)
  );

  if (statements.length > 0) {
    await env.DB.batch(statements);
  }
}
