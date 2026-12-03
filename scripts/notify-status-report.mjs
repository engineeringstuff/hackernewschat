import { readFileSync } from "node:fs";

function parseJson(value) {
  try {
    return JSON.parse(value || "null");
  } catch {
    return null;
  }
}

export function buildStatusReport({
  payload,
  topicPayload,
  dailyPayload,
  topicsEnabled,
  thresholds,
  now,
  env = process.env
}) {
  if (!Array.isArray(payload) || !payload[0]?.results) {
    throw new Error("status query failed");
  }

  const cursors = Object.fromEntries(
    (payload?.[0]?.results ?? []).map((row) => [row.name, Number(row.value)])
  );
  const lag = cursors.notify_last_success ? now - cursors.notify_last_success : null;
  const jevSuccess = cursors.topic_jev_last_success_at ?? null;
  const jevOpenUntil = cursors.topic_jev_open_until ?? 0;
  const topicData = topicsEnabled ? topicPayload : null;
  const topicQueue = topicData?.[0]?.results?.[0]?.topic_queue ?? null;
  const topicFanout = topicData?.[1]?.results?.[0]?.topic_fanout ?? null;
  const topicPending = topicData?.[2]?.results?.[0]?.topic_pending ?? null;
  const topicDlq = topicData?.[3]?.results?.[0]?.topic_dlq ?? null;
  const topicPushPending = topicData?.[4]?.results?.[0]?.topic_push_pending ?? null;
  const topicFailures = topicData?.[5]?.results?.[0]?.topic_failures ?? null;
  const topicAuth = topicData?.[6]?.results?.[0]?.topic_auth ?? 0;
  const todayUsage = dailyPayload?.[0]?.results?.[0] ?? null;
  const inputRate = Number(env.JEV_INPUT_USD_PER_MTOK || 0);
  const outputRate = Number(env.JEV_OUTPUT_USD_PER_MTOK || 0);
  const estimatedCostUsd =
    todayUsage && (inputRate > 0 || outputRate > 0)
      ? (todayUsage.input_tokens / 1_000_000) * inputRate +
        (todayUsage.output_tokens / 1_000_000) * outputRate
      : null;
  const failures = [];

  if (lag !== null && lag > thresholds.notifyLagSeconds) {
    failures.push(`notification lag ${lag}s`);
  }
  if ((payload?.[1]?.results?.[0]?.pending ?? 0) > thresholds.notifyPending) {
    failures.push(`pending > ${thresholds.notifyPending}`);
  }
  if ((payload?.[2]?.results?.[0]?.dlq ?? 0) > thresholds.notifyDlq) {
    failures.push(`notification DLQ > ${thresholds.notifyDlq}`);
  }
  if ((payload?.[4]?.results?.[0]?.watch_pending ?? 0) > thresholds.watchPending) {
    failures.push(`watch pending > ${thresholds.watchPending}`);
  }
  if ((payload?.[8]?.results?.[0]?.push_dlq ?? 0) > thresholds.pushDlq) {
    failures.push(`push DLQ > ${thresholds.pushDlq}`);
  }
  if (cursors.last_prune_at && now - cursors.last_prune_at > thresholds.pruneStaleSeconds) {
    failures.push("prune stale");
  }

  if (topicsEnabled && topicData) {
    if (topicQueue > thresholds.topicQueue) {
      failures.push(`topic queue > ${thresholds.topicQueue}`);
    }
    if (topicFanout > thresholds.topicFanout) {
      failures.push(`topic fanout > ${thresholds.topicFanout}`);
    }
    if (topicPending > thresholds.topicPending) {
      failures.push(`topic pending > ${thresholds.topicPending}`);
    }
    if (topicDlq > thresholds.topicDlq) {
      failures.push(`topic DLQ > ${thresholds.topicDlq}`);
    }
    if (topicPushPending > thresholds.topicPushBacklog) {
      failures.push(`topic push backlog > ${thresholds.topicPushBacklog}`);
    }
    if (topicFailures > thresholds.topicClassifyFailures) {
      failures.push(`topic classification failures > ${thresholds.topicClassifyFailures}`);
    }
    if (topicAuth > 0) {
      failures.push("topic provider auth > 0");
    }
    if (
      topicQueue > 0 &&
      (jevSuccess === null || now - jevSuccess > thresholds.topicClassificationStaleSeconds)
    ) {
      failures.push(
        jevSuccess === null
          ? "classification has not succeeded yet"
          : `classification stale ${now - jevSuccess}s`
      );
    }
    if (jevOpenUntil > now) {
      failures.push(`Jev circuit open until ${jevOpenUntil}`);
    }
  }

  return {
    cursors,
    notifyLagSeconds: lag,
    pending: payload?.[1]?.results?.[0]?.pending ?? null,
    dlq: payload?.[2]?.results?.[0]?.dlq ?? null,
    notifications: payload?.[3]?.results?.[0]?.notifications ?? null,
    watchPending: payload?.[4]?.results?.[0]?.watch_pending ?? null,
    pushActive: payload?.[5]?.results?.[0]?.push_active ?? null,
    pushDisabled: payload?.[6]?.results?.[0]?.push_disabled ?? null,
    pushSuppressedThisHour: payload?.[7]?.results?.[0]?.push_suppressed ?? null,
    pushDlq: payload?.[8]?.results?.[0]?.push_dlq ?? null,
    topicsEnabled,
    topicQueue,
    topicFanout,
    topicPending,
    topicDlq,
    topicPushPending,
    topicFailures,
    topicAuth,
    scoreRevision: cursors.topics_revision ?? 0,
    topicJev: {
      requests: cursors.topic_jev_requests ?? 0,
      inputTokens: cursors.topic_jev_input_tokens ?? 0,
      outputTokens: cursors.topic_jev_output_tokens ?? 0,
      today: {
        requests: todayUsage?.requests ?? 0,
        inputTokens: todayUsage?.input_tokens ?? 0,
        outputTokens: todayUsage?.output_tokens ?? 0
      },
      estimatedCostUsd,
      lastSuccessAt: jevSuccess,
      circuitOpenUntil: jevOpenUntil
    },
    failures
  };
}

export function reportFromEnv(input, env = process.env) {
  const thresholds = JSON.parse(readFileSync("config/health-thresholds.json", "utf8"));
  return buildStatusReport({
    payload: JSON.parse(input),
    topicPayload: env.TOPICS_ENABLED === "1" ? parseJson(env.TOPIC_JSON) : null,
    dailyPayload: env.TOPICS_ENABLED === "1" ? parseJson(env.DAILY_JSON) : null,
    topicsEnabled: env.TOPICS_ENABLED === "1",
    thresholds,
    now: Math.floor(Date.now() / 1000),
    env
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let input = "";
  process.stdin.on("data", (chunk) => {
    input += chunk;
  });
  process.stdin.on("end", () => {
    try {
      const report = reportFromEnv(input);
      console.log(JSON.stringify(report, null, 2));
      if (report.failures.length > 0) {
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  });
}
