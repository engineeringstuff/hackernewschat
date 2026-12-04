import type { TopicDefinition } from "./topics";

export const TOPIC_KEYWORDS: Record<string, readonly string[]> = {
  ai: [
    "ai",
    "artificial intelligence",
    "machine learning",
    "deep learning",
    "neural",
    "llm",
    "large language model",
    "gpt",
    "chatgpt",
    "openai",
    "anthropic",
    "transformer",
    "model weights",
    "inference"
  ],
  security: [
    "security",
    "vulnerability",
    "vulnerabilities",
    "cve",
    "rce",
    "exploit",
    "malware",
    "ransomware",
    "phishing",
    "encryption",
    "tls",
    "openssl",
    "breach",
    "passkey",
    "password",
    "zero-day",
    "supply chain attack",
    "post-quantum"
  ],
  programming: [
    "programming",
    "compiler",
    "interpreter",
    "debug",
    "debugging",
    "refactor",
    "code",
    "developer",
    "software",
    "rust",
    "python",
    "javascript",
    "typescript",
    "golang",
    "java",
    "c++",
    "api"
  ],
  "open-source": [
    "open source",
    "open-source",
    "oss",
    "maintainer",
    "maintainership",
    "license",
    "github",
    "gitlab",
    "fork",
    "community"
  ],
  startups: [
    "startup",
    "startups",
    "seed",
    "seed round",
    "series a",
    "venture",
    "venture capital",
    "vc",
    "founder",
    "funding",
    "accelerator",
    "acquisition",
    "ipo"
  ],
  hardware: [
    "hardware",
    "chip",
    "chips",
    "semiconductor",
    "cpu",
    "gpu",
    "risc-v",
    "arm",
    "tsmc",
    "ssd",
    "battery",
    "sensor",
    "device"
  ],
  science: [
    "study",
    "studies",
    "research",
    "scientist",
    "physics",
    "biology",
    "chemistry",
    "experiment",
    "paper",
    "journal",
    "peer review",
    "vaccine",
    "dna",
    "crispr"
  ],
  space: [
    "space",
    "nasa",
    "spacex",
    "rocket",
    "satellite",
    "orbit",
    "moon",
    "mars",
    "telescope",
    "jwst",
    "starship",
    "astronomy",
    "lunar"
  ],
  web: [
    "web",
    "browser",
    "css",
    "html",
    "dom",
    "frontend",
    "wasm",
    "webassembly",
    "firefox",
    "chrome",
    "safari",
    "http/3"
  ],
  databases: [
    "database",
    "postgres",
    "postgresql",
    "sqlite",
    "mysql",
    "sql",
    "query",
    "index",
    "b-tree",
    "duckdb",
    "mongodb",
    "redis",
    "storage engine"
  ],
  linux: [
    "linux",
    "kernel",
    "systemd",
    "wayland",
    "gnu",
    "ubuntu",
    "debian",
    "fedora",
    "distro",
    "openbsd",
    "freebsd"
  ],
  apple: [
    "apple",
    "mac",
    "macos",
    "iphone",
    "ipad",
    "ios",
    "swift",
    "xcode",
    "m1",
    "m2",
    "m3",
    "m4",
    "m5"
  ],
  policy: [
    "policy",
    "regulation",
    "regulators",
    "law",
    "bill",
    "senate",
    "congress",
    "eu",
    "court",
    "ruling",
    "government",
    "antitrust",
    "copyright",
    "digital id",
    "consent"
  ],
  climate: [
    "climate",
    "energy",
    "solar",
    "wind",
    "emissions",
    "carbon",
    "heat pump",
    "heat pumps",
    "nuclear",
    "electricity",
    "environment",
    "renewable"
  ],
  cryptocurrency: [
    "crypto",
    "cryptocurrency",
    "bitcoin",
    "ethereum",
    "blockchain",
    "stablecoin",
    "defi",
    "nft",
    "miner",
    "miners",
    "token",
    "web3"
  ],
  gaming: [
    "game",
    "games",
    "gaming",
    "nintendo",
    "playstation",
    "xbox",
    "steam",
    "godot",
    "unity",
    "emulator",
    "speedrun",
    "console"
  ],
  health: [
    "health",
    "medical",
    "medicine",
    "disease",
    "vaccine",
    "cancer",
    "drug",
    "fda",
    "hospital",
    "doctor",
    "mental health",
    "sleep",
    "nutrition",
    "cardiovascular"
  ]
};

export interface KeywordResult {
  model: string;
  scores: Map<string, number>;
  failures: Map<string, string>;
  usage: { input_tokens: number; output_tokens: number };
  requests: number;
  success: boolean;
}

function escape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matches(title: string, keyword: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${escape(keyword)}(?=$|[^a-z0-9])`, "i").test(title);
}

export function keywordScores(
  title: string,
  topics: readonly Pick<TopicDefinition, "id">[]
): Map<string, number> {
  const scores = new Map<string, number>();
  for (const topic of topics) {
    const keywords = TOPIC_KEYWORDS[topic.id] ?? [];
    scores.set(topic.id, keywords.some((keyword) => matches(title, keyword)) ? 1 : 0);
  }
  return scores;
}

export function keywordResult(
  title: string,
  topics: readonly Pick<TopicDefinition, "id">[]
): KeywordResult {
  return {
    model: "keywords",
    scores: keywordScores(title, topics),
    failures: new Map(),
    usage: { input_tokens: 0, output_tokens: 0 },
    requests: 0,
    success: true
  };
}
