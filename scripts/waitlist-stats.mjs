import { execFileSync } from "node:child_process";

const target = process.argv[2] ?? "local";
if (!["local", "staging", "production"].includes(target)) {
  console.error("usage: node scripts/waitlist-stats.mjs local|staging|production");
  process.exit(2);
}

const config = target === "local" ? "wrangler.toml" : `wrangler.${target}.toml`;
const locality = target === "local" ? "--local" : "--remote";
const common = ["--binding", "WAITLIST", "--config", config, locality];
const list = JSON.parse(
  execFileSync("npx", ["wrangler", "kv", "key", "list", ...common], {
    encoding: "utf8"
  })
);

let firstCreatedAt = null;
let lastCreatedAt = null;
const domains = new Map();

for (const entry of list) {
  const value = execFileSync(
    "npx",
    ["wrangler", "kv", "key", "get", entry.name, "--text", ...common],
    { encoding: "utf8" }
  ).trim();

  try {
    const parsed = JSON.parse(value);
    if (typeof parsed.createdAt === "number") {
      firstCreatedAt =
        firstCreatedAt === null ? parsed.createdAt : Math.min(firstCreatedAt, parsed.createdAt);
      lastCreatedAt =
        lastCreatedAt === null ? parsed.createdAt : Math.max(lastCreatedAt, parsed.createdAt);
    }

    if (typeof parsed.email === "string" && parsed.email.includes("@")) {
      const domain = parsed.email.split("@")[1];
      domains.set(domain, (domains.get(domain) ?? 0) + 1);
    }
  } catch {
    continue;
  }
}

console.log(
  JSON.stringify(
    {
      target,
      count: list.length,
      firstCreatedAt,
      lastCreatedAt,
      domains: [...domains.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([domain, count]) => ({ domain, count }))
    },
    null,
    2
  )
);
