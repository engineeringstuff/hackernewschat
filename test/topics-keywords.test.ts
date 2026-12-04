import { describe, expect, it } from "vitest";
import { TOPIC_KEYWORDS, keywordResult, keywordScores } from "../src/shared/topic-keywords";
import { TOPICS } from "../src/shared/topics";

describe("keyword classifier", () => {
  it("covers every topic", () => {
    expect(Object.keys(TOPIC_KEYWORDS).sort()).toEqual(TOPICS.map((topic) => topic.id).sort());
  });

  it("scores every topic and matches obvious keywords", () => {
    const scores = keywordScores("Postgres 18 adds asynchronous I/O", TOPICS);
    expect(scores.size).toBe(TOPICS.length);
    expect(scores.get("databases")).toBe(1);
    expect(scores.get("ai")).toBe(0);

    const result = keywordResult("Postgres 18 adds asynchronous I/O", TOPICS);
    expect(result).toMatchObject({ model: "keywords", requests: 0, success: true });
    expect(result.scores.get("databases")).toBe(1);
    expect(result.failures.size).toBe(0);
  });

  it("uses word boundaries for short keywords", () => {
    expect(keywordScores("Said the AI researcher", TOPICS).get("ai")).toBe(1);
    expect(keywordScores("A said tale", TOPICS).get("ai")).toBe(0);
  });
});
