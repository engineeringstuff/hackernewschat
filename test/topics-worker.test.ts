import { env as testEnv } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/shared/env";
import { TOPIC_CONFIG_DEFAULTS } from "../src/shared/topics";
import { runTopicTick, type TopicTickJob } from "../src/worker/topics/worker";

const config = { ...TOPIC_CONFIG_DEFAULTS, enabled: true };
const fakeEnv = {} as Env;
const calls: string[] = [];

let clock = 0;

function job(name: string, run?: () => Promise<void>): TopicTickJob {
  return {
    name,
    run: async () => {
      calls.push(name);
      await run?.();
    }
  };
}

beforeEach(() => {
  calls.length = 0;
  clock = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runTopicTick", () => {
  it("does nothing when topics are disabled", async () => {
    await runTopicTick(fakeEnv, { ...config, enabled: false }, [], [job("reconcile")]);
    expect(calls).toEqual([]);
  });

  it("runs the jobs in order", async () => {
    await runTopicTick(
      fakeEnv,
      config,
      [],
      [job("reconcile"), job("classify"), job("fanout"), job("flush"), job("push"), job("prune")]
    );
    expect(calls).toEqual(["reconcile", "classify", "fanout", "flush", "push", "prune"]);
  });

  it("runs the default job list against an empty database", async () => {
    await runTopicTick(testEnv as typeof testEnv, config);
  });

  it("continues after a job failure", async () => {
    await runTopicTick(
      fakeEnv,
      config,
      [],
      [
        job("reconcile"),
        job("classify", async () => {
          throw new Error("boom");
        }),
        job("fanout"),
        job("flush")
      ]
    );
    expect(calls).toEqual(["reconcile", "classify", "fanout", "flush"]);
  });

  it("stops before the next job when the 20-second deadline expires", async () => {
    vi.spyOn(Date, "now").mockImplementation(() => clock);

    await runTopicTick(
      fakeEnv,
      config,
      [],
      [
        job("reconcile"),
        job("classify", async () => {
          clock = 30_000;
        }),
        job("fanout")
      ]
    );

    expect(calls).toEqual(["reconcile", "classify"]);
  });
});
