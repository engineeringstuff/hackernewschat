import { describe, expect, it } from "vitest";
import { TOPIC_MODEL, defineTopic } from "../src/shared/topics";
import { badgesForScores } from "../src/worker/topics/badges";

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

describe("badgesForScores", () => {
  it("filters by current revision/model and threshold, then sorts", () => {
    const result = badgesForScores(
      [
        {
          story_id: 1,
          topic_id: "ai",
          score: 0.9,
          topic_revision: ai.revision,
          model: TOPIC_MODEL
        },
        {
          story_id: 1,
          topic_id: "security",
          score: 0.8,
          topic_revision: security.revision,
          model: TOPIC_MODEL
        },
        {
          story_id: 1,
          topic_id: "ai",
          score: 0.95,
          topic_revision: "old",
          model: TOPIC_MODEL
        },
        {
          story_id: 2,
          topic_id: "ai",
          score: 0.5,
          topic_revision: ai.revision,
          model: TOPIC_MODEL
        },
        {
          story_id: 3,
          topic_id: "security",
          score: 0.8,
          topic_revision: security.revision,
          model: "old"
        }
      ],
      [ai, security],
      { badgeThreshold: 0.65 }
    );

    expect(result.get(1)).toEqual([
      { id: "ai", label: "AI", score: 0.9 },
      { id: "security", label: "Security", score: 0.8 }
    ]);
    expect(result.has(2)).toBe(false);
    expect(result.has(3)).toBe(false);
  });

  it("uses per-topic badge thresholds", () => {
    const strict = defineTopic({
      id: "strict",
      label: "Strict",
      instructions: "Strict topic",
      badgeThreshold: 0.9,
      introducedAt: 0
    });
    const loose = defineTopic({
      id: "loose",
      label: "Loose",
      instructions: "Loose topic",
      badgeThreshold: 0.3,
      introducedAt: 0
    });
    const result = badgesForScores(
      [
        {
          story_id: 1,
          topic_id: "strict",
          score: 0.8,
          topic_revision: strict.revision,
          model: TOPIC_MODEL
        },
        {
          story_id: 1,
          topic_id: "loose",
          score: 0.8,
          topic_revision: loose.revision,
          model: TOPIC_MODEL
        }
      ],
      [strict, loose],
      { badgeThreshold: 0.65 }
    );

    expect(result.get(1)).toEqual([{ id: "loose", label: "Loose", score: 0.8 }]);
  });

  it("breaks equal-score ties by topic id", () => {
    const a = defineTopic({ id: "a", label: "A", instructions: "A", introducedAt: 0 });
    const b = defineTopic({ id: "b", label: "B", instructions: "B", introducedAt: 0 });
    const result = badgesForScores(
      [
        {
          story_id: 1,
          topic_id: "b",
          score: 0.9,
          topic_revision: b.revision,
          model: TOPIC_MODEL
        },
        {
          story_id: 1,
          topic_id: "a",
          score: 0.9,
          topic_revision: a.revision,
          model: TOPIC_MODEL
        }
      ],
      [a, b],
      { badgeThreshold: 0.65 }
    );

    expect(result.get(1)).toEqual([
      { id: "a", label: "A", score: 0.9 },
      { id: "b", label: "B", score: 0.9 }
    ]);
  });
});
