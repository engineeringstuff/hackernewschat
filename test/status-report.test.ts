// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildStatusReport } from "../scripts/notify-status-report.mjs";

const thresholds = {
  notifyLagSeconds: 900,
  notifyPending: 500,
  notifyDlq: 100,
  watchPending: 500,
  pushDlq: 0,
  pruneStaleSeconds: 7200,
  topicQueue: 500,
  topicFanout: 500,
  topicPending: 5000,
  topicDlq: 100,
  topicPushBacklog: 500,
  topicClassifyFailures: 100,
  topicClassificationStaleSeconds: 1800
};

function count(value: number) {
  return [{ results: [{ n: value }] }];
}

function topicCount(key: string, value: number) {
  return [{ results: [{ [key]: value }] }];
}

function legacyPayload(now: number) {
  return [
    { results: [{ name: "notify_last_success", value: now - 30 }] },
    count(0),
    count(0),
    count(0),
    count(0),
    count(0),
    count(0),
    count(0),
    count(0)
  ];
}

describe("notify-status report", () => {
  it("skips topic checks and fields when topics are disabled", () => {
    const now = 1_000_000;
    const report = buildStatusReport({
      payload: legacyPayload(now),
      topicPayload: topicCount("topic_queue", 999),
      dailyPayload: null,
      topicsEnabled: false,
      thresholds,
      now
    });

    expect(report.topicQueue).toBeNull();
    expect(report.failures).toEqual([]);
    expect(report.topicJev.today).toEqual({ requests: 0, inputTokens: 0, outputTokens: 0 });
  });

  it("reports topic backlog, auth, staleness, and an open circuit", () => {
    const now = 1_000_000;
    const report = buildStatusReport({
      payload: [
        {
          results: [
            { name: "notify_last_success", value: now - 30 },
            { name: "topic_jev_last_success_at", value: now - 2_000 },
            { name: "topic_jev_open_until", value: now + 60 }
          ]
        },
        count(0),
        count(0),
        count(0),
        count(0),
        count(0),
        count(0),
        count(0),
        count(0)
      ],
      topicPayload: [
        ...topicCount("topic_queue", 501),
        ...topicCount("topic_fanout", 0),
        ...topicCount("topic_pending", 0),
        ...topicCount("topic_dlq", 0),
        ...topicCount("topic_push_pending", 0),
        ...topicCount("topic_failures", 0),
        ...topicCount("topic_auth", 1)
      ],
      dailyPayload: null,
      topicsEnabled: true,
      thresholds,
      now
    });

    expect(report.failures).toEqual(
      expect.arrayContaining([
        "topic queue > 500",
        "topic provider auth > 0",
        "classification stale 2000s",
        `Jev circuit open until ${now + 60}`
      ])
    );
  });

  it("estimates cost from configured rates", () => {
    const now = 1_000_000;
    const report = buildStatusReport({
      payload: legacyPayload(now),
      topicPayload: [
        ...topicCount("topic_queue", 0),
        ...topicCount("topic_fanout", 0),
        ...topicCount("topic_pending", 0),
        ...topicCount("topic_dlq", 0),
        ...topicCount("topic_push_pending", 0),
        ...topicCount("topic_failures", 0),
        ...topicCount("topic_auth", 0)
      ],
      dailyPayload: [
        { results: [{ requests: 1, input_tokens: 1_000_000, output_tokens: 500_000 }] }
      ],
      topicsEnabled: true,
      thresholds,
      now,
      env: {
        JEV_INPUT_USD_PER_MTOK: "2",
        JEV_OUTPUT_USD_PER_MTOK: "4"
      }
    });

    expect(report.topicJev.estimatedCostUsd).toBe(4);
  });
});
