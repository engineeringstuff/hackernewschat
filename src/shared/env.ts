import type { PushMessage } from "./queue";

export interface Env {
  DB: D1Database;
  LISTS: R2Bucket;
  PUSH_QUEUE: Queue<PushMessage>;
  TICKER: DurableObjectNamespace;
  ASSETS: Fetcher;
  ENVIRONMENT: string;
  SITE_ORIGIN: string;
  TURNSTILE_SITE_KEY?: string;
  ALGOLIA_BASE_URL: string;
  FIREBASE_BASE_URL: string;
  PAIRING_HMAC_SECRET?: string;
  TOKEN_HMAC_SECRET?: string;
  CLICK_HMAC_SECRET?: string;
  TURNSTILE_SECRET_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  ALERT_WEBHOOK_URL?: string;
  POSTMARK_TOKEN?: string;
  ALERT_EMAIL_TO?: string;
  ALERT_EMAIL_FROM?: string;
  POSTMARK_MESSAGE_STREAM?: string;
  REDIRECT_TO?: string;
  BUILD_SHA?: string;
  TICK_HIT_CAP?: string;
  PUSH_TEST_DELAY_MS?: string;
  TOPIC_CLASSIFY_ENABLED?: string;
  TOPIC_CLASSIFIER?: string;
  TYPESAFE_API_KEY?: string;
  HEALTH_TOKEN?: string;
  ITEM_RATE_LIMITER?: RateLimit;
  COMMENTS_RATE_LIMITER?: RateLimit;
  META_RATE_LIMITER?: RateLimit;
}

export interface Variables {
  requestId: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: Variables;
};
