import { describe, expect, it } from "vitest";
import type { Env } from "../src/shared/env";
import {
  defineTopic,
  loadTopicConfig,
  TOPICS,
  topicConfigRevision,
  topicRevision,
  validateTopics,
  type TopicDefinition
} from "../src/shared/topics";

const disabledEnv = { TOPIC_CLASSIFY_ENABLED: "0" } as unknown as Env;

describe("topics", () => {
  it("derives a stable revision from instructions and criteria", () => {
    const first = defineTopic({
      id: "ai",
      label: "AI",
      instructions: "Is this about AI?",
      introducedAt: 0
    });
    const same = defineTopic({
      id: "ai",
      label: "AI",
      instructions: "Is this about AI?",
      introducedAt: 0
    });
    const changed = defineTopic({
      id: "ai",
      label: "AI",
      instructions: "Is this about security?",
      introducedAt: 0
    });

    expect(first.revision).toBe(same.revision);
    expect(first.revision).not.toBe(changed.revision);
    expect(first.revision).toBe(topicRevision(first));
  });

  it("includes per-topic thresholds in the revision", () => {
    const base = defineTopic({
      id: "ai",
      label: "AI",
      instructions: "Is this about AI?",
      introducedAt: 0
    });
    const strict = defineTopic({
      id: "ai",
      label: "AI",
      instructions: "Is this about AI?",
      badgeThreshold: 0.8,
      notifyThreshold: 0.9,
      introducedAt: 0
    });

    expect(strict.revision).not.toBe(base.revision);
  });

  it("validates per-topic thresholds", () => {
    const valid = defineTopic({
      id: "ai",
      label: "AI",
      instructions: "Is this about AI?",
      badgeThreshold: 0.7,
      notifyThreshold: 0.85,
      introducedAt: 0
    });
    expect(validateTopics([valid])).toEqual([]);

    expect(
      validateTopics([
        defineTopic({
          id: "ai",
          label: "AI",
          instructions: "Is this about AI?",
          badgeThreshold: 0.9,
          notifyThreshold: 0.8,
          introducedAt: 0
        })
      ])
    ).toContain("notifyThreshold must be greater than badgeThreshold: ai");

    expect(
      validateTopics([
        defineTopic({
          id: "ai",
          label: "AI",
          instructions: "Is this about AI?",
          badgeThreshold: 1.2,
          introducedAt: 0
        })
      ])
    ).toContain("invalid badgeThreshold: ai");
  });

  it("ships a valid initial taxonomy", () => {
    expect(validateTopics(TOPICS)).toEqual([]);
    expect(TOPICS.length).toBeGreaterThan(0);
  });

  it("validates slugs, duplicates, and stale revisions", () => {
    const valid = defineTopic({
      id: "ai",
      label: "AI",
      instructions: "Is this about AI?",
      introducedAt: 0
    });
    expect(validateTopics([valid])).toEqual([]);

    const stale: TopicDefinition = { ...valid, revision: "00000000" };
    expect(validateTopics([valid, valid])).toContain("duplicate id: ai");
    expect(validateTopics([{ ...valid, id: "AI" }])).toContain("invalid id: AI");
    expect(validateTopics([stale])).toContain("stale revision: ai");
  });

  it("loads defaults while disabled", () => {
    const config = loadTopicConfig(disabledEnv);

    expect(config.enabled).toBe(false);
    expect(config.notifyThreshold).toBeGreaterThan(config.badgeThreshold);
    expect(config.flushScanLimit).toBeGreaterThanOrEqual(config.digestMaxStories);
  });

  it("requires the API key when enabled", () => {
    expect(() => loadTopicConfig({ TOPIC_CLASSIFY_ENABLED: "1" } as unknown as Env)).toThrow(
      /TYPESAFE_API_KEY/
    );

    expect(() =>
      loadTopicConfig({
        TOPIC_CLASSIFY_ENABLED: "1",
        TYPESAFE_API_KEY: "test-key"
      } as unknown as Env)
    ).not.toThrow();
  });

  it("allows the keyword classifier without a Jev key", () => {
    expect(() =>
      loadTopicConfig({
        TOPIC_CLASSIFY_ENABLED: "1",
        TOPIC_CLASSIFIER: "keywords"
      } as unknown as Env)
    ).not.toThrow();
  });

  it("includes env-only overrides in the config revision", () => {
    const base = topicConfigRevision(disabledEnv);
    const overridden = topicConfigRevision({
      TOPIC_CLASSIFY_ENABLED: "0",
      TOPIC_BADGE_THRESHOLD: "0.7"
    } as unknown as Env);

    expect(topicConfigRevision(disabledEnv)).toBe(base);
    expect(overridden).not.toBe(base);
  });

  it("applies env overrides and rejects invalid combinations", () => {
    const config = loadTopicConfig({
      TOPIC_CLASSIFY_ENABLED: "0",
      TOPIC_BADGE_THRESHOLD: "0.5",
      TOPIC_PUSH_PER_TICK: "10"
    } as unknown as Env);

    expect(config.badgeThreshold).toBe(0.5);
    expect(config.pushPerTick).toBe(10);

    expect(() =>
      loadTopicConfig({
        TOPIC_CLASSIFY_ENABLED: "0",
        TOPIC_NOTIFY_THRESHOLD: "0.5"
      } as unknown as Env)
    ).toThrow(/notifyThreshold/);

    expect(() =>
      loadTopicConfig({
        TOPIC_CLASSIFY_ENABLED: "0",
        TOPIC_FLUSH_SCAN_LIMIT: "2"
      } as unknown as Env)
    ).toThrow(/flushScanLimit/);
  });
});
