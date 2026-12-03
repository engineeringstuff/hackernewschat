import type { Env } from "../../shared/env";
import { alert } from "../../shared/alert";
import { TOPIC_MODEL, type TopicConfig, type TopicDefinition } from "../../shared/topics";

const JEV_URL = "https://api.typesafe.ai/v1/systemone";

export interface JevResult {
  model: string;
  scores: Map<string, number>;
  failures: Map<string, string>;
  usage: { input_tokens: number; output_tokens: number };
  requests: number;
  success: boolean;
}

interface JevShardResponse {
  model?: string;
  answers?: Record<string, { type?: string; noul?: number }>;
  usage?: { input_tokens?: number; output_tokens?: number };
}

function estimateTopicTokens(topic: TopicDefinition): number {
  const text = `${topic.id}${topic.instructions}${JSON.stringify(topic.criteria ?? {})}`;
  return Math.ceil(text.length / 4) + 8;
}

export function shardTopics(
  title: string,
  topics: readonly TopicDefinition[],
  config: TopicConfig
): TopicDefinition[][] {
  const shards: TopicDefinition[][] = [];
  let current: TopicDefinition[] = [];
  let tokens = Math.ceil(title.length / 4) + 8;

  for (const topic of topics) {
    const topicTokens = estimateTopicTokens(topic);
    const full =
      current.length > 0 &&
      (current.length >= config.maxPerRequest || tokens + topicTokens > config.maxTokensPerRequest);
    if (full) {
      shards.push(current);
      current = [];
      tokens = Math.ceil(title.length / 4) + 8;
    }
    current.push(topic);
    tokens += topicTokens;
  }

  if (current.length > 0) {
    shards.push(current);
  }

  return shards;
}

async function requestShard(
  env: Env,
  title: string,
  topics: readonly TopicDefinition[],
  config: TopicConfig
): Promise<JevShardResponse> {
  const key = env.TYPESAFE_API_KEY;
  if (!key) {
    throw new Error("TYPESAFE_API_KEY is missing");
  }

  const questions = Object.fromEntries(
    topics.map((topic) => [
      topic.id,
      {
        type: "noul",
        instructions: topic.instructions,
        ...(topic.criteria ? { criteria: topic.criteria } : {})
      }
    ])
  );
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.jevTimeoutMs);

  try {
    const response = await fetch(JEV_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ model: TOPIC_MODEL, state: { title }, questions }),
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`Jev HTTP ${response.status}`);
    }

    try {
      return (await response.json()) as JevShardResponse;
    } catch (error) {
      throw new Error("Jev response was not JSON", { cause: error });
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Jev request timed out", { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

interface CircuitState {
  failures: number;
  openUntil: number;
}

async function readCircuit(env: Env): Promise<CircuitState | null> {
  if (!("DB" in env) || !env.DB) {
    return null;
  }
  const rows = await env.DB.prepare(
    "SELECT name, value FROM cursor WHERE name IN ('topic_jev_failures','topic_jev_open_until')"
  ).all<{ name: string; value: number }>();
  const values = new Map((rows.results ?? []).map((row) => [row.name, row.value]));
  return {
    failures: values.get("topic_jev_failures") ?? 0,
    openUntil: values.get("topic_jev_open_until") ?? 0
  };
}

async function writeCircuit(env: Env, failures: number, openUntil: number): Promise<void> {
  if (!("DB" in env) || !env.DB) {
    return;
  }
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('topic_jev_failures', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    ).bind(failures),
    env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('topic_jev_open_until', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    ).bind(openUntil)
  ]);
}

export async function classifyStory(
  env: Env,
  title: string,
  topics: readonly TopicDefinition[],
  config: TopicConfig
): Promise<JevResult> {
  const result: JevResult = {
    model: TOPIC_MODEL,
    scores: new Map(),
    failures: new Map(),
    usage: { input_tokens: 0, output_tokens: 0 },
    requests: 0,
    success: false
  };
  const now = Math.floor(Date.now() / 1000);
  const circuit = await readCircuit(env);
  if (circuit && circuit.openUntil > now) {
    for (const topic of topics) {
      result.failures.set(topic.id, "circuit_open");
    }
    return result;
  }

  const shards = shardTopics(title, topics, config);
  result.requests = shards.length;
  const settled: PromiseSettledResult<JevShardResponse>[] = [];

  for (let index = 0; index < shards.length; index += config.jevConcurrency) {
    const batch = shards.slice(index, index + config.jevConcurrency);
    settled.push(
      ...(await Promise.allSettled(batch.map((shard) => requestShard(env, title, shard, config))))
    );
  }

  let providerFailure = false;
  let fulfilled = 0;
  settled.forEach((outcome, index) => {
    const shard = shards[index] ?? [];
    if (outcome.status === "rejected") {
      providerFailure = true;
      const message =
        outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
      for (const topic of shard) {
        result.failures.set(topic.id, message);
      }
      return;
    }

    fulfilled += 1;
    const payload = outcome.value;
    if (payload.model && payload.model !== TOPIC_MODEL) {
      for (const topic of shard) {
        result.failures.set(topic.id, "model_mismatch");
      }
      return;
    }
    if (payload.model) {
      result.model = payload.model;
    }
    result.usage.input_tokens += payload.usage?.input_tokens ?? 0;
    result.usage.output_tokens += payload.usage?.output_tokens ?? 0;

    for (const topic of shard) {
      const answer = payload.answers?.[topic.id];
      if (
        answer?.type === "noul" &&
        typeof answer.noul === "number" &&
        Number.isFinite(answer.noul) &&
        answer.noul >= 0 &&
        answer.noul <= 1
      ) {
        result.scores.set(topic.id, answer.noul);
      } else {
        result.failures.set(topic.id, "invalid_answer");
      }
    }
  });

  result.success = fulfilled > 0 && result.scores.size > 0;

  if (circuit) {
    if (providerFailure) {
      const failures = circuit.failures + 1;
      const openUntil =
        failures >= config.jevCircuitFailures ? now + config.jevCircuitCooldownSeconds : 0;
      await writeCircuit(env, failures, openUntil);
      if (openUntil > 0 && circuit.openUntil <= now) {
        await alert(env, "topic_jev_circuit_open", { openUntil });
      }
    } else {
      await writeCircuit(env, 0, 0);
    }
  }

  return result;
}
