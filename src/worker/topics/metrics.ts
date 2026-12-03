import type { Env } from "../../shared/env";
import { errorMessage, log } from "../../shared/log";
import { cacheKey, cachedJson } from "../cache";

export interface TopicMetrics {
  lastClassificationAt: number | null;
  scoreRevision: number;
  jevRequests: number;
  jevInputTokens: number;
  jevOutputTokens: number;
  jevTodayRequests: number;
  jevTodayInputTokens: number;
  jevTodayOutputTokens: number;
  circuitOpenUntil: number;
}

const EMPTY: TopicMetrics = {
  lastClassificationAt: null,
  scoreRevision: 0,
  jevRequests: 0,
  jevInputTokens: 0,
  jevOutputTokens: 0,
  jevTodayRequests: 0,
  jevTodayInputTokens: 0,
  jevTodayOutputTokens: 0,
  circuitOpenUntil: 0
};

async function computeTopicMetrics(env: Env): Promise<TopicMetrics> {
  try {
    const rows = await env.DB.prepare(
      `SELECT name, value FROM cursor WHERE name IN (
         'topic_jev_last_success_at',
         'topic_jev_requests',
         'topic_jev_input_tokens',
         'topic_jev_output_tokens',
         'topic_jev_open_until',
         'topics_revision'
       )`
    ).all<{ name: string; value: number }>();
    const values = new Map((rows.results ?? []).map((row) => [row.name, row.value]));

    let today: { requests: number; input_tokens: number; output_tokens: number } | null = null;
    try {
      const day = new Date().toISOString().slice(0, 10);
      today = await env.DB.prepare(
        `SELECT requests, input_tokens, output_tokens
           FROM topic_jev_usage WHERE day = ?`
      )
        .bind(day)
        .first<{ requests: number; input_tokens: number; output_tokens: number }>();
    } catch {
      today = null;
    }

    return {
      lastClassificationAt: values.get("topic_jev_last_success_at") ?? null,
      scoreRevision: values.get("topics_revision") ?? 0,
      jevRequests: values.get("topic_jev_requests") ?? 0,
      jevInputTokens: values.get("topic_jev_input_tokens") ?? 0,
      jevOutputTokens: values.get("topic_jev_output_tokens") ?? 0,
      jevTodayRequests: today?.requests ?? 0,
      jevTodayInputTokens: today?.input_tokens ?? 0,
      jevTodayOutputTokens: today?.output_tokens ?? 0,
      circuitOpenUntil: values.get("topic_jev_open_until") ?? 0
    };
  } catch (error) {
    log("warn", "topic_metrics_read_failed", { error: errorMessage(error) });
    return EMPTY;
  }
}

export async function loadTopicMetrics(env: Env): Promise<TopicMetrics> {
  const metrics = await cachedJson<TopicMetrics | null>(
    cacheKey(env.ENVIRONMENT, "topic-metrics"),
    60,
    () => computeTopicMetrics(env)
  );
  return metrics ?? EMPTY;
}
