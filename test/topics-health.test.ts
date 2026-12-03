import { createExecutionContext, env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TOPICS } from "../src/shared/topics";
import { createApp } from "../src/worker/app";
import { cacheKey } from "../src/worker/cache";
import { loadTopicMetrics } from "../src/worker/topics/metrics";

const names = [
  "topic_jev_requests",
  "topic_jev_input_tokens",
  "topic_jev_output_tokens",
  "topic_jev_last_success_at",
  "topic_jev_open_until",
  "topics_revision"
];

async function reset(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM cursor WHERE name IN (${names.map(() => "?").join(", ")})`).bind(
      ...names
    ),
    env.DB.prepare("DELETE FROM topic_jev_usage")
  ]);
  await caches.default.delete(cacheKey(env.ENVIRONMENT, "topic-metrics"));
}

beforeEach(reset);
afterEach(reset);

describe("topic health metrics", () => {
  it("keeps cumulative metrics when the daily usage table is unavailable", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_jev_requests', 4)"),
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_jev_input_tokens', 400)"),
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_jev_output_tokens', 40)"),
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_jev_last_success_at', 1234)"),
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topics_revision', 7)")
    ]);
    await caches.default.delete(cacheKey(env.ENVIRONMENT, "topic-metrics"));

    const failingDb = new Proxy(env.DB, {
      get(target, property, receiver) {
        if (property === "prepare") {
          return (sql: string) => {
            if (sql.includes("topic_jev_usage")) {
              throw new Error("missing topic_jev_usage");
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });

    const metrics = await loadTopicMetrics({ ...env, DB: failingDb } as typeof env);
    expect(metrics).toMatchObject({
      lastClassificationAt: 1234,
      scoreRevision: 7,
      jevRequests: 4,
      jevInputTokens: 400,
      jevOutputTokens: 40,
      jevTodayRequests: 0,
      jevTodayInputTokens: 0,
      jevTodayOutputTokens: 0
    });
  });

  it("returns empty metrics when the cursor query fails", async () => {
    await caches.default.delete(cacheKey(env.ENVIRONMENT, "topic-metrics"));
    const failingDb = new Proxy(env.DB, {
      get(target, property, receiver) {
        if (property === "prepare") {
          return (sql: string) => {
            if (sql.includes("FROM cursor")) {
              throw new Error("cursor unavailable");
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });

    const metrics = await loadTopicMetrics({ ...env, DB: failingDb } as typeof env);
    expect(metrics).toMatchObject({
      lastClassificationAt: null,
      scoreRevision: 0,
      jevRequests: 0,
      jevTodayRequests: 0
    });
  });

  it("keeps detailed Jev metrics behind the health token", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_jev_requests', 4)"),
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_jev_input_tokens', 400)"),
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_jev_output_tokens', 40)"),
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_jev_last_success_at', 1234)"),
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topic_jev_open_until', 0)"),
      env.DB.prepare("INSERT INTO cursor (name, value) VALUES ('topics_revision', 7)"),
      env.DB.prepare(
        "INSERT INTO topic_jev_usage (day, requests, input_tokens, output_tokens) VALUES (?, 2, 200, 20)"
      ).bind(new Date().toISOString().slice(0, 10))
    ]);

    const publicResponse = await SELF.fetch("https://example.com/api/health");
    expect(publicResponse.status).toBe(200);
    const publicBody = (await publicResponse.json()) as {
      topics: {
        enabled: boolean;
        taxonomy: number;
        lastClassificationAt?: number | null;
        jev?: unknown;
      };
    };
    expect(publicBody.topics).toMatchObject({
      enabled: false,
      taxonomy: TOPICS.length
    });
    expect(publicBody.topics).not.toHaveProperty("lastClassificationAt");
    expect(publicBody.topics).not.toHaveProperty("jev");

    const detailResponse = await createApp().fetch(
      new Request("https://example.com/api/health", {
        headers: { "x-health-token": "test-token" }
      }),
      { ...env, HEALTH_TOKEN: "test-token" } as typeof env,
      createExecutionContext()
    );
    expect(detailResponse.status).toBe(200);
    const body = (await detailResponse.json()) as {
      topics: {
        lastClassificationAt: number | null;
        scoreRevision: number;
        jev: {
          requests: number;
          inputTokens: number;
          outputTokens: number;
          today: { requests: number; inputTokens: number; outputTokens: number };
          circuitOpenUntil: number;
        };
      };
    };

    expect(body.topics).toMatchObject({
      lastClassificationAt: 1234,
      scoreRevision: 7,
      jev: {
        requests: 4,
        inputTokens: 400,
        outputTokens: 40,
        today: { requests: 2, inputTokens: 200, outputTokens: 20 },
        circuitOpenUntil: 0
      }
    });
  });
});
