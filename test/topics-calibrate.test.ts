// @vitest-environment node
import { describe, expect, it } from "vitest";
import labelsRaw from "./fixtures/topic-eval.json?raw";
import type { Env } from "../src/shared/env";
import { TOPIC_KEYWORDS, keywordScores } from "../src/shared/topic-keywords";
import { TOPIC_CONFIG_DEFAULTS, TOPICS } from "../src/shared/topics";
import { classifyStory } from "../src/worker/topics/jev";

interface Sample {
  title: string;
  expected: string[];
}

interface Recommendation {
  threshold: number;
  precision: number;
  recall: number;
  f1: number;
  positives: number;
}

interface ScoredSample {
  sample: Sample;
  scores: Map<string, number>;
}

const samples = JSON.parse(labelsRaw) as Sample[];
const key = process.env.TYPESAFE_API_KEY;
const enabled = process.env.TOPIC_CALIBRATE === "1" && Boolean(key);
const CANDIDATES = [0.5, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95];

function recommendThresholds(
  results: readonly ScoredSample[],
  topics: readonly { id: string }[]
): Map<string, Recommendation> {
  const recommendations = new Map<string, Recommendation>();

  for (const topic of topics) {
    const positives = results.filter(({ sample }) => sample.expected.includes(topic.id)).length;
    let best: Recommendation | null = null;
    for (const threshold of CANDIDATES) {
      let truthPositives = 0;
      let falsePositives = 0;
      let falseNegatives = 0;

      for (const { sample, scores } of results) {
        const predicted = (scores.get(topic.id) ?? 0) >= threshold;
        const actual = sample.expected.includes(topic.id);
        if (predicted && actual) {
          truthPositives += 1;
        } else if (predicted && !actual) {
          falsePositives += 1;
        } else if (!predicted && actual) {
          falseNegatives += 1;
        }
      }

      const precision =
        truthPositives + falsePositives > 0
          ? truthPositives / (truthPositives + falsePositives)
          : 0;
      const recall =
        truthPositives + falseNegatives > 0
          ? truthPositives / (truthPositives + falseNegatives)
          : 0;
      const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

      if (
        !best ||
        f1 > best.f1 ||
        (f1 === best.f1 && precision > best.precision) ||
        (f1 === best.f1 && precision === best.precision && threshold > best.threshold)
      ) {
        best = { threshold, precision, recall, f1, positives };
      }
    }
    if (best) {
      recommendations.set(topic.id, best);
    }
  }

  return recommendations;
}

function globalMetrics(results: readonly ScoredSample[], threshold: number) {
  let truthPositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;

  for (const { sample, scores } of results) {
    const expected = new Set(sample.expected);
    for (const topic of TOPICS) {
      const predicted = (scores.get(topic.id) ?? 0) >= threshold;
      const actual = expected.has(topic.id);
      if (predicted && actual) {
        truthPositives += 1;
      } else if (predicted && !actual) {
        falsePositives += 1;
      } else if (!predicted && actual) {
        falseNegatives += 1;
      }
    }
  }

  const precision =
    truthPositives + falsePositives > 0 ? truthPositives / (truthPositives + falsePositives) : 0;
  const recall =
    truthPositives + falseNegatives > 0 ? truthPositives / (truthPositives + falseNegatives) : 0;
  return { truthPositives, falsePositives, falseNegatives, precision, recall };
}

describe("calibration fixture", () => {
  it("has a larger, valid labeled set", () => {
    expect(samples.length).toBeGreaterThanOrEqual(100);
    const topicIds = new Set(TOPICS.map((topic) => topic.id));
    expect(new Set(samples.map((sample) => sample.title)).size).toBe(samples.length);

    for (const sample of samples) {
      expect(sample.expected.every((id) => topicIds.has(id))).toBe(true);
      expect(new Set(sample.expected).size).toBe(sample.expected.length);
    }
  });

  it("covers every topic with keyword rules", () => {
    expect(new Set(Object.keys(TOPIC_KEYWORDS))).toEqual(new Set(TOPICS.map((topic) => topic.id)));
  });

  it("reports a deterministic keyword baseline", () => {
    const results = samples.map((sample) => ({
      sample,
      scores: keywordScores(sample.title, TOPICS)
    }));
    const metrics = globalMetrics(results, 0.5);
    console.log(
      `keyword baseline precision=${metrics.precision.toFixed(3)} recall=${metrics.recall.toFixed(3)} tp=${metrics.truthPositives} fp=${metrics.falsePositives} fn=${metrics.falseNegatives}`
    );
    expect(results).toHaveLength(samples.length);
    expect(metrics.truthPositives + metrics.falseNegatives).toBeGreaterThan(0);
  });

  it("recommends the best per-topic threshold", () => {
    const ai = TOPICS.find((topic) => topic.id === "ai");
    if (!ai) {
      throw new Error("Missing ai topic");
    }

    const recommendations = recommendThresholds(
      [
        { sample: { title: "a", expected: ["ai"] }, scores: new Map([["ai", 0.9]]) },
        { sample: { title: "b", expected: ["ai"] }, scores: new Map([["ai", 0.7]]) },
        { sample: { title: "c", expected: [] }, scores: new Map([["ai", 0.6]]) }
      ],
      [ai]
    );

    expect(recommendations.get("ai")).toMatchObject({
      threshold: 0.7,
      precision: 1,
      recall: 1,
      f1: 1
    });
  });
});

describe.skipIf(!enabled)("topic calibration", () => {
  it("reports precision and recall at candidate thresholds", async () => {
    const env = { TYPESAFE_API_KEY: key as string } as unknown as Env;
    const config = { ...TOPIC_CONFIG_DEFAULTS, enabled: true };
    const results: ScoredSample[] = [];

    for (const sample of samples) {
      const result = await classifyStory(env, sample.title, TOPICS, config);
      if (result.failures.size > 0) {
        console.log(`failures for "${sample.title}":`, [...result.failures.entries()]);
      }
      results.push({ sample, scores: result.scores });
    }

    const scored = results.reduce((total, result) => total + result.scores.size, 0);
    expect(scored).toBeGreaterThan(0);

    for (const threshold of CANDIDATES) {
      const metrics = globalMetrics(results, threshold);
      console.log(
        `threshold=${threshold.toFixed(2)} precision=${metrics.precision.toFixed(3)} recall=${metrics.recall.toFixed(3)} tp=${metrics.truthPositives} fp=${metrics.falsePositives} fn=${metrics.falseNegatives}`
      );
    }

    const keywordResults = samples.map((sample) => ({
      sample,
      scores: keywordScores(sample.title, TOPICS)
    }));
    const keywordMetrics = globalMetrics(keywordResults, 0.5);
    console.log(
      `keyword baseline precision=${keywordMetrics.precision.toFixed(3)} recall=${keywordMetrics.recall.toFixed(3)} tp=${keywordMetrics.truthPositives} fp=${keywordMetrics.falsePositives} fn=${keywordMetrics.falseNegatives}`
    );
    const keywordRecommendations = recommendThresholds(keywordResults, TOPICS);
    for (const [topicId, recommendation] of [...keywordRecommendations].sort()) {
      console.log(
        `keyword-topic=${topicId} precision=${recommendation.precision.toFixed(3)} recall=${recommendation.recall.toFixed(3)} f1=${recommendation.f1.toFixed(3)} positives=${recommendation.positives}`
      );
    }

    const recommendations = recommendThresholds(results, TOPICS);
    for (const [topicId, recommendation] of [...recommendations].sort()) {
      console.log(
        `topic=${topicId} threshold=${recommendation.threshold.toFixed(2)} precision=${recommendation.precision.toFixed(3)} recall=${recommendation.recall.toFixed(3)} f1=${recommendation.f1.toFixed(3)} positives=${recommendation.positives}`
      );
    }

    expect(results).toHaveLength(samples.length);
    expect(recommendations.size).toBe(TOPICS.length);
  }, 300_000);
});
