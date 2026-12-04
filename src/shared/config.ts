import topicDefaults from "../../config/topic-defaults.json";

export const HN_ORIGIN = "https://news.ycombinator.com";

export const TTL = {
  listHtml: 120,
  itemHtml: 120,
  meta: 90,
  seo: 3_600,
  tree: 120,
  stale: 86_400
} as const;

export const MAX_TREE_BYTES = 4 * 1024 * 1024;
export const MAX_RENDER_NODES = 2_000;
export const MAX_JSON_BODY_BYTES = 64 * 1024;

export const HN_FETCH_TIMEOUT_MS = 10_000;
export const HN_FETCH_RETRIES = 2;
export const HN_RETRY_BACKOFF_MS = 250;

export const LIST_FETCH_CONCURRENCY = 10;
export const LIST_REFRESH_DEADLINE_MS = 45_000;
export const LIST_SNAPSHOT_LEASE_SECONDS = 120;
export const LIST_REFRESH_INTERVALS = {
  topstories: 55,
  newest: 300,
  askstories: 300,
  showstories: 300
} as const;

export const DAILY_LIMITS = {
  claimIp: 50,
  pairIp: 30,
  pairUsername: 20,
  pairGlobal: 1000,
  recoverIp: 10,
  recoverUsername: 10,
  verifyIp: 30
} as const;

export const WATCH = {
  maxPerUser: 10,
  ttlSeconds: 7 * 24 * 60 * 60,
  batchSeconds: 15 * 60,
  flushLimit: 50
} as const;

export const SAVED = {
  maxPerUser: 200
} as const;

export const TOPIC = topicDefaults;

export const RATE_LIMITS = {
  item: { limit: 60, windowMs: 60_000 },
  comments: { limit: 30, windowMs: 60_000 },
  meta: { limit: 120, windowMs: 60_000 },
  claim: { limit: 10, windowMs: 60_000 },
  pair: { limit: 10, windowMs: 60_000 },
  recover: { limit: 5, windowMs: 60_000 },
  account: { limit: 60, windowMs: 60_000 }
} as const;
