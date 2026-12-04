# Contributor guide

Technical orientation for people working on Hack and Chat. Start with the README for the product
overview, then use this file for architecture, invariants, and the change workflow.

## What it is

Unofficial Hacker News companion — get notified on comment replies, and more. The service never posts
or votes on a user's behalf; reply and vote actions open Hacker News. Source:
https://github.com/engineeringstuff/hackernewschat.

- Stack: TypeScript, Hono, Cloudflare Workers, D1, R2, Queues, a Ticker Durable Object, Wrangler,
  Vitest, Playwright.
- Runtime: Node.js >= 22.12, npm 11.
- Staging: `https://test.hackandchat.com`, with its own D1/R2/queues/DO, Turnstile, and secrets,
  separate from production. Deploy tooling requires `CLOUDFLARE_ACCOUNT_ID` and
  `HACKANDCHAT_ACCOUNT_ID` to match before touching remote resources.
- Release: tag `v0.3.5`; current code is `v128`. Production is live at
  `https://hackandchat.com` and reports its exact `buildSha` at `/api/health`.
- Production: `https://hackandchat.com`, with its own D1/R2/queues and Turnstile configuration.
- CI runs locally (`npm run ci`); GitHub Actions is manual-only while hosted billing is unresolved.
  Deploys remain manual. `/api/health` exposes `buildSha` so deployed builds can be identified.

Read next:

- [`docs/archive/02. PLAN.md`](docs/archive/02.%20PLAN.md) — architecture/design notes.
- [`docs/archive/01. DECISIONS.md`](docs/archive/01.%20DECISIONS.md) — ADRs and rejected alternatives.
- [`docs/07. OPERATIONS.md`](docs/07.%20OPERATIONS.md) — deployment, alerts, retention, runbook.
- [`docs/05. LEGAL-GATES.md`](docs/05.%20LEGAL-GATES.md) — content, trademark, privacy gates.
- [`docs/08. TOPICS-DESIGN.md`](docs/08.%20TOPICS-DESIGN.md) — topic subscriptions, badges, digest,
  and analytics design.
- [`docs/09. TOPICS-IMPLEMENTATION.md`](docs/09.%20TOPICS-IMPLEMENTATION.md) — topic state machines,
  transition SQL, bounds, ops, and Jev spike.
- [`AGENTS.md`](AGENTS.md) — repository-specific agent conventions.

## Current state

- Read path: implemented (lists, items, sanitizer, cache/ETag, PWA, production).
- Social unfurls: absolute canonical/`og:url`, a static 1200×630 OG image, story-specific
  descriptions, `og:type=article`, and comment permalinks that jump to the comment. `/item`
  remains `noindex`.
- Technical SEO: `robots.txt`, origin-aware `sitemap.xml`, `llms.txt`, and the IndexNow key file are
  Worker routes; JSON-LD (`WebSite`/`Organization`, `WebApplication`, `WebPage`) is emitted on the
  indexable pages. Production deploys submit the sitemap URLs to IndexNow; run
  `BASE_URL=... npm run indexnow:submit` manually when needed.
- Waitlist: retired. The public form is removed and `/waitlist` and `/api/waitlist` return 410.
- Claims/inbox: implemented (claims, devices, verification/recovery, pairing, backfill, Ticker
  notifications, inbox, settings, retention).
- Web Push: implemented (VAPID, subscription UI, Queue delivery, signed single-use click
  attribution, per-device controls, DLQ). Live provider/browser delivery remains a manual release
  check.
- Watched threads: verified users can watch up to 10 stories for 7 days. New comments are aggregated
  into one digest notification every 15 minutes; reply notifications remain immediate, and watch
  pushes have a separate hourly budget.
- Saved stories: verified users can save up to 200 stories for later without notifications. Saved
  entries persist until removed or the account is purged and are stored in `saved_stories`,
  separate from watch rows.
- Live polling: implemented (90-second meta and 10-minute summary checks, incremental refresh,
  inactivity pause with refresh on focus, longer hidden-tab backoff, load-new affordance). HTML,
  item, and tree caches are 120 seconds; meta is 90 seconds.
- Comment threads: root comments have a `[−]`/`[+]` collapse control that hides the root and its
  subtree; “Replies” uses a native chevron disclosure (`▾`/`▸`) to hide children at any depth. The
  root toggle is JS-only, while the Replies disclosure works without JavaScript. Newly loaded
  comments are highlighted until viewed, then cleared after 10 seconds. Collapsed comment and
  Replies state is remembered in local storage.
- Sharing and safety: stories/comments support native share with a copy-link fallback; inbox rows can
  mute an author using private preferences.
- Topic subscriptions: implemented (17 topics, page-1 classification, per-topic thresholds,
  clickable badges, topic index and filtered pages, item/thread badges, digest inbox, push/click
  attribution, read-only topic stats, account export/purge, retention, and Jev usage/last-success
  health metrics). Topic pages have a Follow toggle backed by `/api/topics/follow`; signed-out
  readers get a benefits prompt, and `/claim` explains account benefits. Jev is the shipped
  classifier; a keyword baseline is kept in the calibration tests for comparison. Topic pages,
  settings, and badges are labeled beta pending calibration and per-topic threshold review.
  Staging is enabled; production is disabled pending launch gates.
- Public launch: not cleared. Counsel approved the legal pages and content re-display; Mirrexa US
  LLC and Delaware jurisdiction are confirmed; real-browser Turnstile is complete. Trademark, DMCA
  agent registration, mailbox aliases, real-provider push, and the launch go/no-go remain.
- The local gate is `npm run ci`; it enforces coverage thresholds, includes `public/sw-policy.js`
  in the coverage set, and checks direct dependency licenses.

## Release blockers

- `npm run check:domain` passes; `hello@`, `security@`, `abuse@`, and `dmca@hackandchat.com` are
  configured. Route `abuse@` and `dmca@` to `hello@` and confirm delivery.
- Hosted CI currently fails before starting because of GitHub account billing/spending limits.
- Production alerts use Postmark email (`POSTMARK_TOKEN`, `ALERT_EMAIL_TO`, `ALERT_EMAIL_FROM`);
  `ALERT_WEBHOOK_URL` is an optional fallback. The token and sender are configured, and a staging
  alert was delivered end-to-end to `team@hackandchat.com` after the clean `eaa08fa` deploy.
- Real-provider Web Push delivery (including iOS/iPadOS installed PWA) remains manual validation.
  Real-browser Turnstile is complete.
- DMCA agent registration/postal/telephone, mailbox aliases, and the public-launch go/no-go are
  outstanding.
- Topic subscriptions: TypeSafe keys are configured in staging and production; validate real digest
  push/click, review the completed 102-title calibration and decide on per-topic overrides, complete
  the TypeSafe/Jev legal review, make a clean topic-only commit, run the remote Time Travel restore
  drill, and obtain production approval.
- See [`RELEASE.md`](RELEASE.md) for the full gate and [`docs/05. LEGAL-GATES.md`](docs/05.%20LEGAL-GATES.md)
  for legal context.

## Quick start

```sh
npm install
npm run db:migrate:local
npm run dev                 # http://127.0.0.1:8787
```

With the dev server running:

```sh
npm run seed:lists          # populate local R2 list snapshots
npm run seed:d1             # optional claim/notification fixture
```

Useful commands:

```sh
npm run ci                  # full local gate
npm test                    # Vitest/Workers only
npm run test:coverage       # coverage + thresholds
npm test -- test/m1.test.ts # one Vitest file
npx playwright test test/e2e/m1-ui.spec.ts
npm run test:e2e:install
npm run push:status staging
npm run notify:status staging
npm run calibrate           # live Jev calibration; requires TYPESAFE_API_KEY in .dev.vars
npm run check:domain
npm run vapid:generate
```

The Playwright config starts the dev server on port 9001; `dev:test` enables topics with a test key.
Development seed routes (`seed-session`, `seed-item`, and `seed-topic`) exist only when
`ENVIRONMENT=development`; E2E tests use unique seeded usernames and the topic seed reuses the
current list snapshot to avoid shared R2/D1 state.

## Architecture

```text
Browser
  -> Worker (Hono SSR/API)
       -> Cache API (HTML/tree/meta/list HTML)
       -> R2 list snapshots
       -> D1 (claims, sessions, proofs, inbox, caps, cursors)
       -> HN Firebase API / Algolia HN Search
  -> Service worker (public-only cache, offline shell, push display/click)

Cron -> Ticker Durable Object -> Algolia/Firebase -> D1 notifications/pending/DLQ
     -> push Queue -> Web Push service (VAPID) -> browser
     -> list snapshot refresh -> R2
     -> prune retention -> D1
```

Main entry points:

- `src/worker/index.ts` — Worker export (fetch, queue, scheduled) and environment redirect guards.
- `src/worker/redirects.ts` — `www`/configured-host redirects.
- `src/worker/app.ts` — Hono composition, body limit, error handling.
- `src/worker/routes/pages.ts` — SSR pages (including `/topics`, `/topic/:id`, and `/topics/stats`),
  `robots.txt`, `sitemap.xml`, `llms.txt`, and the IndexNow key file.
- `src/worker/routes/api.ts` — read APIs, live comment summary/incremental APIs, health (basic
  public payload plus `HEALTH_TOKEN`-gated detail), and development seed endpoints.
- `src/worker/topics/*` — capture, Jev classification, badge lookup, fan-out, digest flush, push,
  prune, read-only stats, Jev metrics, and the `runTopicTick` orchestrator. Only the story title is
  sent to Jev; comments, usernames, and URLs are not.
- `src/worker/routes/claims.ts` — claim/verify/pair/recover/backfill APIs.
- `src/worker/routes/account.ts` — preferences, mute, devices, push, export, purge, logout.
- `src/worker/identity.ts` — cookies, CSRF, idle expiry, device tokens.
- `src/worker/claims.ts` — claim issuance, proof purpose/device binding, recovery, backfill.
- `src/worker/inbox.ts` / `settings.ts` — private SSR inbox/settings and push controls.
- `src/shared/push.ts` / `src/worker/push.ts` — endpoint validation, click signing/recording.
- `src/ticker/push.ts` / `src/worker/queue.ts` — Ticker enqueue and encrypted Queue delivery.
- `src/worker/prune.ts` — hourly retention windows.
- `src/ticker/index.ts` — Durable Object alarm/heartbeat; skips ingestion and revalidation when
  there are no claims, watches, pending notifications, or notifications.
- `src/ticker/ingest.ts` — notification windows, caps/mutes, pending/DLQ.
- `src/ticker/revalidate.ts` — deleted-comment revalidation.

## Data model

D1 tables are defined in `migrations/`:

- Identity: `claims`, `claim_tokens`, `claim_proofs`, `claim_recoveries`, `pair_codes`.
- Activity: `claimed_comments`, `claimed_stories`, `comment_authors`.
- Inbox: `notifications` (`kind` = `reply`, `story`, or `watch`), `notify_pending`, `notify_dlq`.
- Watch: `watched_stories` (per-user story watch and expiry), `saved_stories` (per-user story
  saves), `watch_pending` (15-minute digest aggregation), `watch_seen` (comment deduplication).
- Push: `push_subs` (VAPID version/fingerprint, last click, disabled state), `push_clicks`
  (single-use signature hashes and `kind`), `push_dlq` (terminal delivery failures).
- Topics: `story_page1`, `story_topic_scores`, `topic_classification_failures`,
  `topic_classify_queue`, `topic_fanout`, `topic_pending`, `topic_notified`,
  `topic_digests`/`topic_digest_items`, `topic_dlq`, `topic_flush_leases`, `topic_flush_due`, and
  `topic_jev_usage` (daily token/request aggregates).
- Preferences: `claims.prefs_json` stores reply/story notification choices, snippet preference, and
  muted authors.
- Limits/ops: `cap_seen`, `cap_counters` (including push-hour counters), `rate_events`, `cursor`.

Important semantics:

- Claims may be verified or unverified. Verified claims are retained until explicit account purge;
  idle unverified claims expire (30 days inactivity, or 7 days with no device).
- Verification waits for HN Firebase profile propagation: a valid proof whose text is not yet
  visible returns `pending`, and the client retries for about 75 seconds.
- `claim_proofs.purpose` is `verify` or `recover`. Verification proofs are device-bound; recovery
  proofs are not. Do not weaken this separation.
- Verified recovery has a 24-hour cooldown with a 25-hour proof. The client persists the pending
  proof and a client-held recovery secret in `localStorage`; the public profile proof alone cannot
  complete recovery.
- Notifications are soft-deleted (`deleted_at`) for revalidation/retention.
- Pending rows have bounded attempts and go to `notify_dlq` when exhausted; deferred retries do not
  consume attempts.
- Push clicks consume a `push_clicks` signature hash, update claim activity, and cannot be replayed.
  Terminal delivery failures go to `push_dlq`.
- Watches are verified-only, limited to 10 active stories per user, expire after 7 days, and ignore
  the user's own comments and muted authors. `watch_pending` batches a story's comments into one
  digest after 15 minutes; the digest is deferred while a reply is pending and skipped if a reply
  notification for the latest comment already exists.
- Saved stories live in a separate `saved_stories` table with a 200-per-user cap and no expiry.
  Saving or watching deletes the other row, so a story is either watched or saved, not both. Saved
  rows never enter the ticker or digest paths; they are deleted on removal, account purge, or claim
  release.
- Muted authors are stored in `claims.prefs_json` and applied during notification ingestion.
- Topic classification is page-1-only and forward-only for new topics. Scores are stored per
  `(story_id, topic_id)` for the current model/revision; per-topic thresholds override the global
  defaults. `/topics`, `/topic/:id`, and item/thread badges are read-only filters.
- Topic fan-out is enqueued once per story; the flush re-derives eligibility from subscriptions and
  current scores, creates at most one digest per user/window, and uses `topic_notified` for
  exactly-once delivery. Topic retention is pending 24h, digests 30d, notified 90d, DLQ 30d, and Jev
  usage 90d. Classification DLQ rows are operational (`username = NULL`); fan-out DLQ rows carry the
  cursor username.
- Cursors are operational state (`heartbeat`, list refresh leases, notification cursor, prune time,
  topic revision/Jev counters).
- UI terminology: user-facing copy says “linked username” for a claim and “add a device” for
  pairing. Table, route, and API names remain `claim`/`pair`.

## Security and correctness invariants

- Private HTML/JSON must send `Cache-Control: no-store` and `Vary: Cookie`; use
  `src/worker/middleware.ts`. Private paths must not enter the service-worker cache.
- Cache keys must include `ENVIRONMENT`. Staging and production share a Cloudflare zone; omitting the
  environment leaks cached HTML/headers across environments. Staging sends
  `X-Robots-Tag: noindex, nofollow` environment-wide. Production is indexable by default, except
  for routes that explicitly set noindex (item/thread/user, settings, notifications, topic pages,
  and some APIs).
- Topic list/topic cache keys include the loaded config revision and refresh on the HTML TTL; item
  keys use per-story score freshness, and ETags include label/rank data. Keep the score/config
  revisions out of the hot path when adding new badge surfaces.
- `/api/health` exposes detailed Jev usage only with `HEALTH_TOKEN` and an `x-health-token` header.
  `/topics/stats` is verified-user-only and read-only. Core pages and unread counts must not query
  topic tables when `TOPIC_CLASSIFY_ENABLED` is off.
- Session cookies are `__Host-` in remote environments; CSRF is a double-submit cookie. Origin checks
  guard state-changing requests.
- Valid sessions mint a missing CSRF cookie on authenticated page loads. Do not reintroduce a
  permanent write lock when the CSRF cookie is absent.
- Keep CSRF/Origin/HMAC/proof-purpose checks when changing claim, pair, verify, recover, device, or
  account flows.
- Recovery must reject verification proofs, expired/replayed proofs, and concurrent execution.
- Turnstile: set both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`, or neither. Half-configuration
  fails closed and deploy checks reject it.
- Push requires a verified claim and a `push_subs` row. Endpoints are allowlisted (HTTPS only);
  click URLs are HMAC-signed, bound to subscription/story/comment, single-use, and recorded through
  `/api/push/click`. VAPID fingerprints invalidate old subscriptions after rotation;
  `pushsubscriptionchange` posts renewals through `/api/push/refresh`.
- Abuse limits are layered: per-isolate buckets, D1 daily counters, optional Turnstile, edge rules.
- Live polling meta/summary responses are no-store; full comment payloads are ETag-cached and
  incremental responses are no-store. Bucketed poll-age/latency metrics are stored without
  identifiers for the M4 gate.
- Retention/prune and revalidation are required for deletions; do not remove them.
- Logs use `src/shared/log.ts`; alerts use `src/shared/alert.ts`. Never log secrets or tokens.

## Generated files and versioning

- `wrangler*.toml` is generated from `config/wrangler-resources.json` and the shared
  `config/topic-defaults.json` by `npm run wrangler:sync`. Each file also carries the
  per-environment `SITE_ORIGIN` used for absolute canonical/social URLs. Staging and production
  never derive it from the request `Host`; local development uses the request origin so `dev` and
  `dev:test` ports both render matching URLs.
- `config/health-thresholds.json` is the shared alert threshold source for cron and
  `npm run notify:status`; `npm run check:resources` validates its shape.
- `config/wrangler-resources.example.json` documents the fork-specific resource fields. Forks must
  replace the IDs, Turnstile site keys, alert inbox, worker names, and domains; see `CONTRIBUTING`.
- `public/_headers` is generated by `npm run headers:sync`.
- `public/sw-paths.js` is generated by `npm run paths:sync`.
- `public/sw-version.js` and the `sw-build` marker in `public/sw.js` are generated by
  `npm run version:sync`; run `paths:sync` first.
- Change `RENDER_VERSION` in `src/shared/version.ts` when HTML/cache output changes; update
  `test/worker.test.ts` if it asserts the version.

```sh
npm run paths:sync
npm run version:sync
npm run headers:sync
npm run wrangler:sync   # after editing config/wrangler-resources.json or topic-defaults.json
npm run ci
```

Migrations are forward-only/additive. Apply locally with `npm run db:migrate:local`; deploy wrappers
apply remote migrations before deployment.

## Change workflow

1. Preserve the private/no-store, CSRF/proof, cache, and retention rules.
2. Add an additive migration for schema changes; update `test/migrations.test.ts` and fixtures.
3. Add tests under `test/` or `test/e2e/`; cover negative/expiry/race paths.
4. Update design/operations/legal notes when behavior or tooling diverges.
5. Run `npm run ci`; fix failures rather than weakening assertions.
6. Deploy staging to `test.hackandchat.com` and run `npm run verify:staging`. Deploy production
   manually after explicit approval, then run `npm run verify:production`.
7. Do not commit `.dev.vars`, secrets, `.wrangler/`, `dist/`, or test artifacts. Do not add hosted
   deploy workflows; CI remains validation-only. Do not commit or push unless asked.

## Limitations

- Web Push requires browser permission; iOS/iPadOS requires installing the PWA. Live provider
  delivery still needs manual validation.
- VAPID fingerprint rotation disables old subscriptions, so users must re-enable push.
- Settings exposes per-device push status/revoke and a capped test push; there is no separate push
  admin dashboard or provider-specific paging.
- `public/app.js` and `public/sw.js` are E2E-covered; only `public/sw-policy.js` is line-instrumented.
- Content permission, trademark, DMCA/counsel review, mailbox delivery confirmation, and launch
  approval remain external. The waitlist is retired; staging entries were exported and purged
  manually during removal, and the KV binding and tooling were removed from the repository.
- Watched threads are story-level only, not arbitrary comment subtrees. Digests are capped at four
  pushes per hour; excess digests remain in the inbox but do not push. Saved stories are listed only
  in Settings and are not part of watch digests.
- Topics are classified on page 1 only; topic pages show current page-1 matches. Per-topic delivery
  modes (digest/off/immediate) and taxonomy admin editing are deferred; only per-topic subscriptions
  and read-only `/topics/stats` exist. Live calibration and per-topic threshold review are pending a
  local Jev key; Jev cost is exposed as requests/tokens, not dollars. Real-device digest push/click
  and the remote D1 Time Travel drill remain manual release checks.
- M3 browser coverage is improved: notificationclick/subscription-change handlers, server-backed
  polling, and the topic pages/settings/digest/stats journey are tested, and `coverage:public`
  reports app.js coverage. Service-worker line coverage remains unavailable; the app.js sample is
  not a CI threshold.
