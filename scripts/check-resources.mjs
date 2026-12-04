import { readFileSync } from "node:fs";

const target = process.argv[2] ?? "all";
const targets = target === "all" ? ["staging", "production"] : [target];

if (!targets.every((entry) => entry === "staging" || entry === "production")) {
  console.error("usage: node scripts/check-resources.mjs staging|production|all");
  process.exit(2);
}

function commonSettings(text) {
  const read = (pattern) => text.match(pattern)?.[1]?.trim();
  return {
    main: read(/^main\s*=\s*"([^"]+)"/m),
    compatibilityDate: read(/^compatibility_date\s*=\s*"([^"]+)"/m),
    compatibilityFlags: read(/^compatibility_flags\s*=\s*\[([^\]]+)\]/m),
    assetsDirectory: read(/^directory\s*=\s*"([^"]+)"/m),
    observabilityEnabled: read(/^enabled\s*=\s*(true|false)/m),
    limitsSubrequests: read(/^subrequests\s*=\s*(\d+)/m),
    limitsCpuMs: read(/^cpu_ms\s*=\s*(\d+)/m),
    crons: read(/^crons\s*=\s*\[([^\]]+)\]/m),
    maxBatchSize: read(/^max_batch_size\s*=\s*(\d+)/m),
    maxBatchTimeout: read(/^max_batch_timeout\s*=\s*(\d+)/m),
    maxRetries: read(/^max_retries\s*=\s*(\d+)/m)
  };
}

const zeroDatabaseId = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;
const topicDefaults = JSON.parse(readFileSync("config/topic-defaults.json", "utf8"));
const topicEnvKey = (key) =>
  `TOPIC_${key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}`;
const ids = {};
let failed = false;

function fail(file, message) {
  console.error(`${file}: ${message}`);
  failed = true;
}

const healthThresholds = JSON.parse(readFileSync("config/health-thresholds.json", "utf8"));
for (const key of [
  "notifyLagSeconds",
  "notifyPending",
  "notifyDlq",
  "watchPending",
  "pushDlq",
  "pruneStaleSeconds",
  "topicQueue",
  "topicFanout",
  "topicPending",
  "topicDlq",
  "topicPushBacklog",
  "topicClassifyFailures",
  "topicClassificationStaleSeconds"
]) {
  const value = healthThresholds[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    fail("config/health-thresholds.json", `invalid ${key}`);
  }
}

for (const environment of targets) {
  const file = `wrangler.${environment}.toml`;
  const text = readFileSync(file, "utf8");
  const read = (pattern) => text.match(pattern)?.[1];
  const expected = `hackernewschat-${environment}`;
  const name = read(/^name\s*=\s*"([^"]+)"/m);
  const environmentValue = read(/^ENVIRONMENT\s*=\s*"([^"]+)"/m);
  const alertEmailTo = read(/^ALERT_EMAIL_TO\s*=\s*"([^"]+)"/m);
  const topicClassifier = read(/^TOPIC_CLASSIFIER\s*=\s*"([^"]+)"/m);
  const siteOrigin = read(/^SITE_ORIGIN\s*=\s*"([^"]+)"/m);
  const databaseId = read(/^\s*database_id\s*=\s*"([^"]+)"/m);
  const databaseName = read(/^\s*database_name\s*=\s*"([^"]+)"/m);
  const bucket = read(/^\s*bucket_name\s*=\s*"([^"]+)"/m);
  const queue = read(/^\s*queue\s*=\s*"([^"]+)"/m);
  const deadLetterQueue = read(/^\s*dead_letter_queue\s*=\s*"([^"]+)"/m);

  if (name !== expected) {
    fail(file, `expected name "${expected}", found "${name ?? "missing"}".`);
  }

  if (environmentValue !== environment) {
    fail(file, `expected ENVIRONMENT "${environment}", found "${environmentValue ?? "missing"}".`);
  }
  if (!alertEmailTo || !alertEmailTo.includes("@")) {
    fail(file, "missing a valid ALERT_EMAIL_TO.");
  }
  if (topicClassifier && topicClassifier !== "jev" && topicClassifier !== "keywords") {
    fail(file, `expected TOPIC_CLASSIFIER "jev" or "keywords", found "${topicClassifier}".`);
  }

  const serveDomain = [...text.matchAll(/^pattern\s*=\s*"([^"]+)"/gm)]
    .map((match) => match[1])
    .find((pattern) => !pattern.startsWith("www."));

  if (!serveDomain) {
    fail(file, "missing a custom-domain [[routes]] pattern.");
  } else if (siteOrigin !== `https://${serveDomain}`) {
    fail(
      file,
      `expected SITE_ORIGIN "https://${serveDomain}", found "${siteOrigin ?? "missing"}".`
    );
  }

  if (!databaseId || zeroDatabaseId.test(databaseId)) {
    fail(file, "replace the placeholder D1 database_id.");
  }

  if (databaseName !== expected) {
    fail(file, `expected D1 database_name "${expected}", found "${databaseName ?? "missing"}".`);
  }

  const topicFlag = read(/^TOPIC_CLASSIFY_ENABLED\s*=\s*"([01])"/m);
  if (topicFlag !== "0" && topicFlag !== "1") {
    fail(file, `expected TOPIC_CLASSIFY_ENABLED "0" or "1", found "${topicFlag ?? "missing"}".`);
  }
  for (const [key, value] of Object.entries(topicDefaults)) {
    const envKey = topicEnvKey(key);
    const actual = read(new RegExp(`^${envKey}\\s*=\\s*"([^"]*)"`, "m"));
    if (actual === undefined) {
      fail(file, `missing ${envKey}.`);
    } else if (actual !== String(value)) {
      fail(file, `expected ${envKey} "${value}", found "${actual}".`);
    }
  }

  if (bucket !== `hackernewschat-lists-${environment}`) {
    fail(
      file,
      `expected R2 bucket "hackernewschat-lists-${environment}", found "${bucket ?? "missing"}".`
    );
  }

  if (!queue || !queue.includes(environment)) {
    fail(file, `expected a ${environment} push queue, found "${queue ?? "missing"}".`);
  }

  if (!deadLetterQueue || !deadLetterQueue.includes(environment)) {
    fail(
      file,
      `expected a ${environment} dead-letter queue, found "${deadLetterQueue ?? "missing"}".`
    );
  }

  ids[environment] = { databaseId };
}

const baseSettings = commonSettings(readFileSync("wrangler.toml", "utf8"));
for (const environment of targets) {
  const file = `wrangler.${environment}.toml`;
  const settings = commonSettings(readFileSync(file, "utf8"));
  for (const [key, value] of Object.entries(baseSettings)) {
    if (settings[key] !== value) {
      fail(file, `non-environment setting "${key}" drifted from wrangler.toml.`);
    }
  }
}

if (targets.length === 2) {
  if (ids.staging.databaseId === ids.production.databaseId) {
    fail(
      "wrangler.staging.toml / wrangler.production.toml",
      "staging and production share a D1 database id."
    );
  }
}

if (failed) {
  process.exit(1);
}

console.log(`Resource IDs and environment names are configured for ${targets.join(", ")}.`);
