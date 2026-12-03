import type { Env } from "../../shared/env";
import { TOPICS, type TopicConfig, type TopicDefinition } from "../../shared/topics";
import { errorMessage, log } from "../../shared/log";
import { reconcileTopicQueue, runTopicClassification } from "./classify";
import { runTopicFanout } from "./fanout";
import { runTopicFlush } from "./flush";
import { runTopicPush } from "./push";
import { runTopicPrune } from "./prune";

export interface TopicTickJob {
  name: string;
  run: () => Promise<void>;
}

export async function runTopicTick(
  env: Env,
  config: TopicConfig,
  topics: readonly TopicDefinition[] = TOPICS,
  jobs?: readonly TopicTickJob[]
): Promise<void> {
  if (!config.enabled) {
    return;
  }

  const deadline = Date.now() + 20_000;
  const work: readonly TopicTickJob[] = jobs ?? [
    { name: "reconcile", run: () => reconcileTopicQueue(env, config, topics) },
    { name: "classify", run: () => runTopicClassification(env, config, topics, deadline) },
    { name: "fanout", run: () => runTopicFanout(env, config, topics) },
    { name: "flush", run: () => runTopicFlush(env, config, topics) },
    { name: "push", run: () => runTopicPush(env, config) },
    { name: "prune", run: () => runTopicPrune(env, config) }
  ];

  for (const job of work) {
    if (Date.now() >= deadline) {
      log("warn", "topic_tick_deadline", { job: job.name });
      break;
    }
    try {
      await job.run();
    } catch (error) {
      log("error", "topic_job_failed", {
        job: job.name,
        error: errorMessage(error)
      });
    }
  }
}
