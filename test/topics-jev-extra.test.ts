import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/shared/env";
import { TOPIC_CONFIG_DEFAULTS, TOPIC_MODEL, defineTopic } from "../src/shared/topics";
import { classifyStory, shardTopics } from "../src/worker/topics/jev";

const env = { TYPESAFE_API_KEY: "test-key" } as unknown as Env;
const config = { ...TOPIC_CONFIG_DEFAULTS, enabled: true };
const ai = defineTopic({
  id: "ai",
  label: "AI",
  instructions: "Is this about AI?",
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

describe("Jev failure branches", () => {
  it("records HTTP 429 as a provider failure", async () => {
    vi.stubGlobal("fetch", async () => new Response("nope", { status: 429 }));
    const result = await classifyStory(env, "Title", [ai], config);
    expect(result.failures.get("ai")).toMatch(/429/);
  });

  it("rejects a model mismatch", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            model: "other-model",
            answers: { ai: { type: "noul", noul: 0.9 } }
          }),
          { headers: { "content-type": "application/json" } }
        )
    );
    const result = await classifyStory(env, "Title", [ai], config);
    expect(result.scores.size).toBe(0);
    expect(result.failures.get("ai")).toBe("model_mismatch");
  });

  it("times out a stalled provider request", async () => {
    vi.stubGlobal(
      "fetch",
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        })
    );
    const result = await classifyStory(env, "Title", [ai], {
      ...config,
      jevTimeoutMs: 10
    });
    expect(result.failures.get("ai")).toMatch(/timed out/);
  });

  it("shards by the token budget", () => {
    expect(
      shardTopics("Title", [ai, security], { ...config, maxTokensPerRequest: 1 })
    ).toHaveLength(2);
  });

  it("preserves the pinned model in successful responses", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            model: TOPIC_MODEL,
            answers: { ai: { type: "noul", noul: 0.9 } }
          }),
          { headers: { "content-type": "application/json" } }
        )
    );
    const result = await classifyStory(env, "Title", [ai], config);
    expect(result.model).toBe(TOPIC_MODEL);
    expect(result.scores.get("ai")).toBe(0.9);
  });
});
