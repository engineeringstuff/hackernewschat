// @vitest-environment node
import { describe, expect, it } from "vitest";
import defaultsRaw from "../config/topic-defaults.json?raw";
import resourcesRaw from "../config/wrangler-resources.json?raw";
import productionRaw from "../wrangler.production.toml?raw";
import stagingRaw from "../wrangler.staging.toml?raw";
import developmentRaw from "../wrangler.toml?raw";
import { TOPIC } from "../src/shared/config";

function topicEnvKey(key: string): string {
  return `TOPIC_${key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}`;
}

describe("topic config drift", () => {
  it("keeps the defaults and generated Wrangler variables in sync", () => {
    const defaults = JSON.parse(defaultsRaw) as Record<string, number>;
    expect(TOPIC).toEqual(defaults);

    for (const [file, text] of [
      ["wrangler.toml", developmentRaw],
      ["wrangler.staging.toml", stagingRaw],
      ["wrangler.production.toml", productionRaw]
    ] as const) {
      for (const [key, value] of Object.entries(TOPIC)) {
        const match = text.match(new RegExp(`^${topicEnvKey(key)}\\s*=\\s*"([^"]*)"`, "m"));
        expect(match?.[1], `${file} ${topicEnvKey(key)}`).toBe(String(value));
      }
    }

    const resources = JSON.parse(resourcesRaw) as Record<string, unknown>;
    expect(resources).not.toHaveProperty("topicDefaults");
  });
});
