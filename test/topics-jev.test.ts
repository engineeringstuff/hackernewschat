import { afterEach, describe, expect, it, vi } from "vitest";
import fixtureRaw from "./fixtures/jev-noul.json?raw";
import type { Env } from "../src/shared/env";
import { TOPIC_CONFIG_DEFAULTS, defineTopic, type TopicConfig } from "../src/shared/topics";
import { classifyStory, shardTopics } from "../src/worker/topics/jev";

const fixture = JSON.parse(fixtureRaw) as { response: unknown };
const env = { TYPESAFE_API_KEY: "test-key" } as unknown as Env;
const config: TopicConfig = { ...TOPIC_CONFIG_DEFAULTS, enabled: true };
const ai = defineTopic({
  id: "ai",
  label: "AI",
  instructions: "Is this about AI?",
  criteria: { true: "AI", false: "Other" },
  introducedAt: 0
});
const security = defineTopic({
  id: "security",
  label: "Security",
  instructions: "Is this about security?",
  introducedAt: 0
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("classifyStory", () => {
  it("sends the confirmed contract and parses noul scores", async () => {
    interface CapturedRequest {
      model: string;
      state: { title: string };
      questions: Record<string, { criteria?: unknown }>;
    }
    const captured: { request?: CapturedRequest } = {};

    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      captured.request = JSON.parse(String(init?.body)) as CapturedRequest;
      return new Response(JSON.stringify(fixture.response), {
        headers: { "content-type": "application/json" }
      });
    });

    const result = await classifyStory(env, "Story title", [ai, security], config);

    expect(result.scores.get("ai")).toBe(0.02);
    expect(result.scores.get("security")).toBe(0.03);
    expect(result.failures.size).toBe(0);
    expect(result.usage.input_tokens).toBe(398);
    expect(captured.request?.model).toBe("jev-1.13.0");
    expect(captured.request?.state).toEqual({ title: "Story title" });
    expect(captured.request?.questions.ai?.criteria).toEqual({ true: "AI", false: "Other" });
  });

  it("shards by maxPerRequest", async () => {
    const requests: unknown[] = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      return new Response(
        JSON.stringify({
          model: "jev-1.13.0",
          answers: {
            ai: { type: "noul", noul: 0.5 },
            security: { type: "noul", noul: 0.5 }
          }
        }),
        { headers: { "content-type": "application/json" } }
      );
    });

    const result = await classifyStory(env, "Story title", [ai, security], {
      ...config,
      maxPerRequest: 1
    });

    expect(requests).toHaveLength(2);
    expect(result.scores.get("ai")).toBe(0.5);
    expect(result.scores.get("security")).toBe(0.5);
  });

  it("records invalid and missing answers as failures", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            model: "jev-1.13.0",
            answers: { ai: { type: "noul", noul: 1.2 } }
          }),
          { headers: { "content-type": "application/json" } }
        )
    );

    const result = await classifyStory(env, "Story title", [ai, security], config);

    expect(result.failures.get("ai")).toBe("invalid_answer");
    expect(result.failures.get("security")).toBe("invalid_answer");
  });

  it("records HTTP failures as failures", async () => {
    vi.stubGlobal("fetch", async () => new Response("nope", { status: 503 }));

    const result = await classifyStory(env, "Story title", [ai], config);

    expect(result.failures.get("ai")).toMatch(/503/);
  });

  it("returns no shards for an empty taxonomy", () => {
    expect(shardTopics("Story title", [], config)).toEqual([]);
  });
});
