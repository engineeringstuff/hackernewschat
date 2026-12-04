import { TOPIC } from "./config";
import type { Env } from "./env";

export interface TopicCriteria {
  true?: string;
  false?: string;
}

export interface TopicDefinition {
  id: string;
  label: string;
  instructions: string;
  criteria?: TopicCriteria;
  introducedAt: number;
  badgeThreshold?: number;
  notifyThreshold?: number;
  revision: string;
}

export interface TopicBadge {
  id: string;
  label: string;
  score?: number;
}

export const TOPIC_MODEL = "jev-1.13.0";

/** Curated initial taxonomy. Every ID must be a stable slug. */
export const TOPICS: readonly TopicDefinition[] = [
  defineTopic({
    id: "ai",
    label: "AI",
    instructions:
      "Is this story title primarily about artificial intelligence, machine learning, large language models, or AI agents?",
    criteria: {
      true: "The title is mainly about an AI model, product, research result, company, or policy.",
      false: "AI is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "security",
    label: "Security",
    instructions:
      "Is this story title primarily about computer security, vulnerabilities, breaches, cryptography, or security tooling?",
    criteria: {
      true: "The title is mainly about a vulnerability, attack, breach, cryptographic system, or security tool.",
      false: "Security is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "programming",
    label: "Programming",
    instructions:
      "Is this story title primarily about software development, programming languages, developer tools, or software engineering practices?",
    criteria: {
      true: "The title is mainly about writing software, language design, developer tooling, or engineering practice.",
      false: "Programming is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "open-source",
    label: "Open Source",
    instructions:
      "Is this story title primarily about open-source software, licensing, maintainership, or open-source projects?",
    criteria: {
      true: "The title is mainly about an open-source project, license, maintainer, or community.",
      false: "Open source is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "startups",
    label: "Startups",
    instructions:
      "Is this story title primarily about startups, founding, fundraising, or early-stage business?",
    criteria: {
      true: "The title is mainly about starting, funding, growing, or running an early-stage company.",
      false: "Startups are incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "hardware",
    label: "Hardware",
    instructions:
      "Is this story title primarily about computer hardware, chips, devices, embedded systems, or robotics?",
    criteria: {
      true: "The title is mainly about physical computing hardware, semiconductors, devices, or robotics.",
      false: "Hardware is incidental, or the title is mainly about software or another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "science",
    label: "Science",
    instructions:
      "Is this story title primarily about scientific research or discoveries outside computing?",
    criteria: {
      true: "The title is mainly about physics, chemistry, biology, medicine, or another scientific field.",
      false: "Science is incidental, or the title is mainly about computing or another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "space",
    label: "Space",
    instructions: "Is this story title primarily about space exploration, astronomy, or rockets?",
    criteria: {
      true: "The title is mainly about space missions, astronomy, launch vehicles, or space science.",
      false: "Space is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "web",
    label: "Web",
    instructions:
      "Is this story title primarily about the web platform, browsers, web standards, or web development?",
    criteria: {
      true: "The title is mainly about browsers, web standards, frontend or backend web development.",
      false: "The web is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "databases",
    label: "Databases",
    instructions:
      "Is this story title primarily about databases, storage systems, or data infrastructure?",
    criteria: {
      true: "The title is mainly about database engines, storage, query systems, or data infrastructure.",
      false: "Databases are incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "linux",
    label: "Linux",
    instructions: "Is this story title primarily about Linux, its kernel, or Linux distributions?",
    criteria: {
      true: "The title is mainly about Linux, the Linux kernel, distributions, or the Linux ecosystem.",
      false: "Linux is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "apple",
    label: "Apple",
    instructions: "Is this story title primarily about Apple products, platforms, or the company?",
    criteria: {
      true: "The title is mainly about Apple hardware, software, services, or business.",
      false: "Apple is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "policy",
    label: "Policy",
    instructions:
      "Is this story title primarily about law, regulation, government policy, or civil liberties?",
    criteria: {
      true: "The title is mainly about legislation, regulation, courts, government policy, or civil liberties.",
      false: "Policy is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "climate",
    label: "Climate",
    instructions:
      "Is this story title primarily about climate change, energy, or environmental sustainability?",
    criteria: {
      true: "The title is mainly about climate, energy systems, decarbonization, or environmental sustainability.",
      false: "Climate is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "cryptocurrency",
    label: "Cryptocurrency",
    instructions:
      "Is this story title primarily about cryptocurrency, blockchains, or digital assets?",
    criteria: {
      true: "The title is mainly about cryptocurrencies, blockchains, tokens, or digital-asset markets.",
      false: "Cryptocurrency is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "gaming",
    label: "Gaming",
    instructions:
      "Is this story title primarily about video games, game development, or the games industry?",
    criteria: {
      true: "The title is mainly about video games, game engines, game development, or the games business.",
      false: "Gaming is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  }),
  defineTopic({
    id: "health",
    label: "Health",
    instructions: "Is this story title primarily about medicine, health, or biomedical research?",
    criteria: {
      true: "The title is mainly about medical treatment, public health, or biomedical research.",
      false: "Health is incidental, or the title is mainly about another subject."
    },
    introducedAt: 0
  })
];

const topicValidationErrors = validateTopics(TOPICS);
if (topicValidationErrors.length > 0) {
  throw new Error(`Invalid topic taxonomy: ${topicValidationErrors.join("; ")}`);
}

export const TOPIC_CONFIG_REVISION = topicRevision({
  instructions: JSON.stringify(
    TOPICS.map((topic) => ({ id: topic.id, label: topic.label, revision: topic.revision }))
  ),
  criteria: { true: JSON.stringify(TOPIC) }
});
export function topicRevision(input: {
  instructions: string;
  criteria?: TopicCriteria;
  badgeThreshold?: number;
  notifyThreshold?: number;
}): string {
  const canonical = JSON.stringify({
    instructions: input.instructions,
    criteria: input.criteria ?? {},
    badgeThreshold: input.badgeThreshold ?? null,
    notifyThreshold: input.notifyThreshold ?? null
  });
  let hash = 0x811c9dc5;
  for (let index = 0; index < canonical.length; index += 1) {
    hash ^= canonical.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function defineTopic(input: Omit<TopicDefinition, "revision">): TopicDefinition {
  return { ...input, revision: topicRevision(input) };
}

export function validateTopics(topics: readonly TopicDefinition[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();

  for (const topic of topics) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(topic.id)) {
      errors.push(`invalid id: ${topic.id}`);
    }
    if (seen.has(topic.id)) {
      errors.push(`duplicate id: ${topic.id}`);
    }
    seen.add(topic.id);
    if (!topic.label.trim()) {
      errors.push(`empty label: ${topic.id}`);
    }
    if (!topic.instructions.trim()) {
      errors.push(`empty instructions: ${topic.id}`);
    }
    if (!Number.isFinite(topic.introducedAt) || topic.introducedAt < 0) {
      errors.push(`invalid introducedAt: ${topic.id}`);
    }
    const badge = topic.badgeThreshold ?? TOPIC.badgeThreshold;
    const notify = topic.notifyThreshold ?? TOPIC.notifyThreshold;
    if (topic.badgeThreshold !== undefined && (badge < 0 || badge > 1)) {
      errors.push(`invalid badgeThreshold: ${topic.id}`);
    }
    if (topic.notifyThreshold !== undefined && (notify < 0 || notify > 1)) {
      errors.push(`invalid notifyThreshold: ${topic.id}`);
    }
    if (notify <= badge) {
      errors.push(`notifyThreshold must be greater than badgeThreshold: ${topic.id}`);
    }
    if (topic.revision !== topicRevision(topic)) {
      errors.push(`stale revision: ${topic.id}`);
    }
  }

  return errors;
}

export type TopicConfig = { enabled: boolean } & {
  [Key in keyof typeof TOPIC]: number;
};

export function topicBadgeThreshold(
  topic: TopicDefinition,
  config: { badgeThreshold: number }
): number {
  return topic.badgeThreshold ?? config.badgeThreshold;
}

export function topicNotifyThreshold(
  topic: TopicDefinition,
  config: { notifyThreshold: number }
): number {
  return topic.notifyThreshold ?? config.notifyThreshold;
}

export function topicConfigRevision(env: Env, topics: readonly TopicDefinition[] = TOPICS): string {
  const config = loadTopicConfig(env);
  return topicRevision({
    instructions: JSON.stringify(
      topics.map((topic) => ({ id: topic.id, label: topic.label, revision: topic.revision }))
    ),
    criteria: { true: JSON.stringify(config) }
  });
}

export const TOPIC_CONFIG_DEFAULTS: TopicConfig = {
  enabled: false,
  ...TOPIC
};

function topicEnvKey(key: keyof typeof TOPIC): string {
  return `TOPIC_${key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}`;
}

function readNumber(env: Env, key: string, fallback: number): number {
  const raw = (env as unknown as Record<string, unknown>)[key];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === "string") {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  throw new Error(`${key} must be a number`);
}

export function loadTopicConfig(env: Env): TopicConfig {
  const enabled = (env.TOPIC_CLASSIFY_ENABLED ?? "0") === "1";
  const numbers = Object.fromEntries(
    (Object.keys(TOPIC) as (keyof typeof TOPIC)[]).map((key) => [
      key,
      readNumber(env, topicEnvKey(key), TOPIC[key])
    ])
  ) as { [Key in keyof typeof TOPIC]: number };

  const config: TopicConfig = { enabled, ...numbers };
  const errors: string[] = [];

  if (config.badgeThreshold < 0 || config.badgeThreshold > 1) {
    errors.push("badgeThreshold must be in [0,1]");
  }
  if (config.notifyThreshold < 0 || config.notifyThreshold > 1) {
    errors.push("notifyThreshold must be in [0,1]");
  }
  if (config.notifyThreshold <= config.badgeThreshold) {
    errors.push("notifyThreshold must be greater than badgeThreshold");
  }
  if (config.flushScanLimit < config.digestMaxStories) {
    errors.push("flushScanLimit must be at least digestMaxStories");
  }
  for (const [key, value] of Object.entries(config)) {
    if (key === "enabled" || key === "badgeThreshold" || key === "notifyThreshold") {
      continue;
    }
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      errors.push(`${key} must be positive`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid topic config: ${errors.join("; ")}`);
  }
  if (enabled && env.TOPIC_CLASSIFIER !== "keywords" && !env.TYPESAFE_API_KEY) {
    throw new Error("TYPESAFE_API_KEY is required when TOPIC_CLASSIFY_ENABLED=1");
  }

  return config;
}
