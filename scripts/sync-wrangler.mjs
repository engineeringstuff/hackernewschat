import { readFileSync, writeFileSync } from "node:fs";

const resources = JSON.parse(readFileSync("config/wrangler-resources.json", "utf8"));
const topicDefaults = JSON.parse(readFileSync("config/topic-defaults.json", "utf8"));

const environments = [
  {
    file: "wrangler.toml",
    name: "hackernewschat",
    environment: "development",
    suffix: "",
    databaseId: "00000000-0000-0000-0000-000000000000",
    alertEmailTo: resources.development?.alertEmailTo ?? "team@hackandchat.com",
    topicClassifyEnabled: "0",
    topicDefaults: topicDefaults
  },
  {
    file: "wrangler.staging.toml",
    name: "hackernewschat-staging",
    environment: "staging",
    suffix: "-staging",
    databaseId: resources.staging.databaseId,
    turnstileSiteKey: resources.staging.turnstileSiteKey ?? "",
    alertEmailTo: resources.staging.alertEmailTo ?? "team@hackandchat.com",
    topicClassifyEnabled: resources.staging.topicClassifyEnabled ?? "0",
    topicDefaults: topicDefaults,
    customDomain: "test.hackandchat.com"
  },
  {
    file: "wrangler.production.toml",
    name: "hackernewschat-production",
    environment: "production",
    suffix: "-production",
    databaseId: resources.production.databaseId,
    turnstileSiteKey: resources.production.turnstileSiteKey ?? "",
    alertEmailTo: resources.production.alertEmailTo ?? "team@hackandchat.com",
    topicClassifyEnabled: resources.production.topicClassifyEnabled ?? "0",
    topicDefaults: topicDefaults,
    customDomain: "hackandchat.com",
    wwwDomain: "www.hackandchat.com"
  }
];

function render({
  name,
  environment,
  suffix,
  databaseId,
  turnstileSiteKey,
  alertEmailTo,
  topicClassifyEnabled,
  topicDefaults = {},
  customDomain,
  wwwDomain,
  redirectTo,
  crons = ["* * * * *"]
}) {
  const siteOrigin = customDomain ? `https://${customDomain}` : "http://127.0.0.1:8787";
  const topicVars = Object.entries(topicDefaults)
    .map(
      ([key, value]) =>
        `TOPIC_${key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()} = "${value}"`
    )
    .join("\n");
  return `name = "${name}"
main = "src/worker/index.ts"
compatibility_date = "2026-11-25"
compatibility_flags = ["nodejs_compat"]

[assets]
directory = "./public"
binding = "ASSETS"

[observability]
enabled = true

[vars]
ALERT_EMAIL_TO = "${alertEmailTo ?? "team@hackandchat.com"}"
ALERT_EMAIL_FROM = "alerts@hackandchat.com"
POSTMARK_MESSAGE_STREAM = "outbound"
ENVIRONMENT = "${environment}"
SITE_ORIGIN = "${siteOrigin}"
TURNSTILE_SITE_KEY = "${turnstileSiteKey ?? ""}"
REDIRECT_TO = "${redirectTo ?? ""}"
TOPIC_CLASSIFY_ENABLED = "${topicClassifyEnabled ?? "0"}"
TOPIC_CLASSIFIER = "jev"
${topicVars}
ALGOLIA_BASE_URL = "https://hn.algolia.com/api/v1"
FIREBASE_BASE_URL = "https://hacker-news.firebaseio.com/v0"

[[d1_databases]]
binding = "DB"
database_name = "hackernewschat${suffix}"
database_id = "${databaseId}"
migrations_dir = "migrations"

[[r2_buckets]]
binding = "LISTS"
bucket_name = "hackernewschat-lists${suffix}"

[[queues.producers]]
binding = "PUSH_QUEUE"
queue = "hackernewschat-push${suffix}"

[[queues.consumers]]
queue = "hackernewschat-push${suffix}"
max_batch_size = 25
max_batch_timeout = 5
max_retries = 10
dead_letter_queue = "hackernewschat-push-dlq${suffix}"

[[durable_objects.bindings]]
name = "TICKER"
class_name = "Ticker"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["Ticker"]

[limits]
subrequests = 10000
cpu_ms = 30000

[triggers]
crons = ${JSON.stringify(crons)}${
    customDomain
      ? `

[[routes]]
pattern = "${customDomain}"
custom_domain = true`
      : ""
  }${
    wwwDomain
      ? `

[[routes]]
pattern = "${wwwDomain}"
custom_domain = true`
      : ""
  }${
    environment === "development"
      ? ""
      : `

[[ratelimits]]
name = "ITEM_RATE_LIMITER"
namespace_id = "${environment === "staging" ? "731101" : "731201"}"

  [ratelimits.simple]
  limit = 60
  period = 60

[[ratelimits]]
name = "COMMENTS_RATE_LIMITER"
namespace_id = "${environment === "staging" ? "731102" : "731202"}"

  [ratelimits.simple]
  limit = 30
  period = 60

[[ratelimits]]
name = "META_RATE_LIMITER"
namespace_id = "${environment === "staging" ? "731103" : "731203"}"

  [ratelimits.simple]
  limit = 120
  period = 60`
  }
`;
}

const check = process.argv.includes("--check");
let failed = false;

for (const environment of environments) {
  const content = render(environment);
  if (check) {
    if (readFileSync(environment.file, "utf8") !== content) {
      console.error(`${environment.file} is out of sync. Run npm run wrangler:sync.`);
      failed = true;
    }
  } else {
    writeFileSync(environment.file, content);
    console.log(`Wrote ${environment.file}.`);
  }
}

if (failed) {
  process.exit(1);
}

if (check) {
  console.log("Wrangler configs are in sync.");
}
