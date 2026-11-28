# PROJECT.md

Onboarding context for AI coding assistants. Read this first, then the normative plan and the
status/operations docs linked below.

## What this is

An unofficial, read-only Hacker News client with a no-login reply inbox and optional Web Push.
Posting stays on Hacker News; reply actions deep-link there. The intended deployment is a private,
single-user tool, not a public Hacker News mirror.

- Stack: TypeScript, Hono, Cloudflare Workers, D1, R2, KV, Queues, a Ticker Durable Object,
  Wrangler, Vitest, Playwright.
- Runtime: Node.js >= 22.12, npm 11.
- Staging: `https://hnchat.mirrexa.ai` (Worker `hackernewschat-staging`).
- Production: not provisioned. Do not create production resources without explicit approval.
- No GitHub Actions or hosted CI/deploy jobs. CI is local `npm run ci`; deploys are manual.

Read next:

- [`docs/02. PLAN.md`](docs/02.%20PLAN.md) — normative product/architecture plan.
- [`docs/01. DECISIONS.md`](docs/01.%20DECISIONS.md) — ADRs and accepted trade-offs.
- [`docs/06. M1-STATUS.md`](docs/06.%20M1-STATUS.md) — implemented M1 scope and known limits.
- [`docs/08. M2-STATUS.md`](docs/08.%20M2-STATUS.md) — implemented M2 push scope and limits.
- [`docs/07. OPERATIONS.md`](docs/07.%20OPERATIONS.md) — deployment, alerts, retention, runbook.
- [`docs/05. LEGAL-GATES.md`](docs/05.%20LEGAL-GATES.md) — launch/legal gates.
- [`AGENTS.md`](AGENTS.md) — repository-specific agent conventions.

## Current status

- M0 read path: implemented (lists, items, sanitiser, cache/ETag, PWA, waitlist, staging).
- M1 claims/inbox: feature-complete on staging (claims, devices, verification/recovery, pairing,
  backfill, Ticker notifications, inbox, settings, retention).
- M2 Web Push: implemented on staging (VAPID, subscription UI, Queue delivery, click attribution).
- M3 live polling: not implemented.
- Public launch: not cleared. Legal review, mailbox/Email Routing setup, DMCA registration,
  trademark/content decisions, and production provisioning remain external gates.
- Last validated locally: `npm run ci` passes with 137 Vitest and 23 Playwright tests.

## Quick start

```sh
npm install
npm run db:migrate:local
npm run dev                 # http://127.0.0.1:8787
```

The dev server needs local list snapshots. In another terminal:

```sh
npm run seed:lists          # dev server must be running
npm run seed:d1             # optional sample claim/notification fixture
```

Useful checks:

```sh
npm run ci                  # full local gate: typecheck, lint, format, dry-runs, Vitest, Playwright
npm test                    # Vitest/Workers only
npm test -- test/m1.test.ts # one Vitest file
npx playwright test test/e2e/m1-ui.spec.ts
npm run test:e2e:install    # once per machine
```

The Playwright config starts the dev server on port 9001 and applies local migrations. Development
seed routes exist only when `ENVIRONMENT=development`. E2E tests intentionally use unique seeded
usernames to avoid shared D1 state.

## Architecture

```text
Browser
  -> Worker (Hono SSR/API)
       -> Cache API (HTML/tree/meta/list HTML)
       -> R2 list snapshots
       -> D1 (claims, sessions, proofs, inbox, caps, cursors)
       -> KV (waitlist)
       -> HN Firebase API / Algolia HN Search
  -> Service worker (public-only cache, offline shell, push display/click)

Cron -> Ticker Durable Object alarm -> Algolia/Firebase -> D1 notifications/pending/DLQ
     -> push Queue -> Web Push service (VAPID) -> browser
     -> list snapshot refresh -> R2
     -> prune retention -> D1
```

Main entry points:

- `src/worker/index.ts` — Worker export (fetch, queue, scheduled).
- `src/worker/app.ts` — Hono composition, body limit, error handling.
- `src/worker/routes/pages.ts` — SSR pages (`/`, `/news`, `/item`, `/claim`, `/pair`, `/recover`,
  `/notifications`, `/settings`, legal pages).
- `src/worker/routes/api.ts` — read APIs, waitlist, health, development seed endpoints.
- `src/worker/routes/claims.ts` — claim/verify/pair/recover/backfill APIs.
- `src/worker/routes/account.ts` — preferences, devices, export, purge, logout.
- `src/worker/identity.ts` — session cookies, CSRF, idle expiry, device tokens.
- `src/worker/claims.ts` — claim issuance, proof purpose/device binding, recovery, backfill.
- `src/worker/inbox.ts` / `settings.ts` — private SSR inbox/settings and push controls.
- `src/shared/push.ts` / `src/worker/push.ts` — endpoint validation, click signing/recording.
- `src/ticker/push.ts` / `src/worker/queue.ts` — Ticker push enqueue and encrypted Queue delivery.
- `src/worker/prune.ts` — hourly retention windows.
- `src/ticker/index.ts` — Durable Object alarm/heartbeat.
- `src/ticker/ingest.ts` — Algolia notification windows, caps/mutes, pending/DLQ.
- `src/ticker/revalidate.ts` — deleted-comment revalidation.
- `src/shared/` — HN adapters, HTTP limits/retries, sanitiser, cache/version, config, crypto, logs.

## Data model

D1 tables are defined in `migrations/`:

- Identity: `claims`, `claim_tokens`, `claim_proofs`, `claim_recoveries`, `pair_codes`.
- Activity: `claimed_comments`, `claimed_stories`, `comment_authors`.
- Inbox: `notifications`, `notify_pending`, `notify_dlq`.
- Limits/ops: `cap_seen`, `cap_counters` (including `push_hour`), `rate_events`, `cursor`,
  `push_subs` (VAPID version, last click, disabled state).

Important semantics:

- Claims may be verified or unverified. Verified claims are retained until explicit account purge;
  idle unverified claims expire (30 days inactivity, or 7 days with no device).
- `claim_proofs.purpose` is `verify` or `recover`. Verification proofs are device-bound; recovery
  proofs are not. Do not weaken this separation.
- Verified recovery has a 24-hour cooldown with a 25-hour proof; the client persists the pending
  proof in `localStorage`.
- Notifications are soft-deleted (`deleted_at`) for revalidation/retention.
- Pending rows have bounded attempts and go to `notify_dlq` when exhausted; deferred retries do not
  consume attempts.
- Cursors are operational state (`heartbeat`, list refresh leases, notification cursor, prune time).

## Security and correctness invariants

- Private HTML/JSON must send `Cache-Control: no-store` and `Vary: Cookie`; use
  `src/worker/middleware.ts` helpers. Private paths must not enter the service-worker cache
  (`public/sw-policy.js`, `config/sw-public-paths.json`).
- Session cookies are `__Host-` in staging/production; CSRF is a double-submit cookie. Origin checks
  guard state-changing requests.
- Valid sessions mint a missing CSRF cookie on authenticated page loads. Do not reintroduce a
  permanent write lock when the CSRF cookie is absent.
- Keep CSRF/Origin/HMAC/proof-purpose checks when changing claim, pair, verify, recover, device, or
  account flows.
- Recovery must reject verification proofs, expired/replayed proofs, and concurrent execution.
- Turnstile: set both `TURNSTILE_SITE_KEY` (public var) and `TURNSTILE_SECRET_KEY` (secret), or
  neither. Half-configuration fails closed and deploy checks reject it. Staging has a managed widget;
  local tests run without keys.
- Push requires a verified claim and a `push_subs` row. Endpoints are allowlisted (HTTPS only); click
  URLs are HMAC-signed for 24 hours and update `last_used_at`; queue delivery uses VAPID, TTL/Urgency,
  and handles 404/410 lifecycle. Do not put endpoints or VAPID private keys in logs.
- Abuse limits are layered: per-isolate buckets, D1 daily counters, optional Turnstile, edge rules.
  Pair/recovery user/global quotas are charged only after validation/success.
- Retention/prune and revalidation are required for deletions; do not remove them.
- Logs use `src/shared/log.ts`; alerts use `src/shared/alert.ts` (5-second timeout, 5-minute
  per-event throttle). Never log secrets or tokens.

## Generated files and versioning

Do not hand-edit generated files carelessly:

- `wrangler.toml`, `wrangler.staging.toml`, `wrangler.production.toml` are generated from
  `config/wrangler-resources.json` by `npm run wrangler:sync`.
- `public/_headers` is generated by `npm run headers:sync`.
- `public/sw-paths.js` is generated by `npm run paths:sync`.
- `public/sw-version.js` and the `sw-build` marker in `public/sw.js` are generated by
  `npm run version:sync`. The marker hashes the SW policy/path files so browser update checks see
  changes; run `paths:sync` before `version:sync`.
- Change `RENDER_VERSION` in `src/shared/version.ts` when HTML/cache output changes; update
  `test/worker.test.ts` if it asserts the version.

Order after changing configuration:

```sh
npm run paths:sync
npm run version:sync
npm run headers:sync
npm run wrangler:sync   # only after editing config/wrangler-resources.json
npm run ci
```

Migrations are forward-only/additive. Apply locally with `npm run db:migrate:local`; deploy wrappers
apply remote migrations before deployment.

## Change workflow

1. Read the relevant docs and preserve the private/no-store, CSRF/proof, cache, and retention rules.
2. Add an additive migration if schema changes; update `test/migrations.test.ts` and local fixtures.
3. Add tests under `test/` or `test/e2e/`; cover negative/expiry/race paths, not only happy paths.
4. Update `docs/02. PLAN.md` when behavior or tooling diverges; update `docs/06`/`docs/07` status.
5. Run `npm run ci`; fix failures rather than weakening assertions.
6. For staging: `CLOUDFLARE_ACCOUNT_ID=... BASE_URL=https://hnchat.mirrexa.ai npm run deploy:staging`,
   then `npm run verify:staging`. Do not deploy production without approval.
7. Do not commit `.dev.vars`, secrets, `.wrangler/`, `dist/`, or test artifacts. Do not add GitHub
   Actions. Do not commit or push unless explicitly asked.

## Known limitations / out of scope

- Live polling (M3) is not implemented.
- Web Push requires browser permission; iOS/iPadOS requires installing the PWA. VAPID-version
  rotation is a resubscribe event. There is no push admin UI or provider-specific paging.
- Pairing includes copyable code/ID plus a server-generated QR code.
- Provider-specific paging is not integrated; a generic `ALERT_WEBHOOK_URL` and push status
  script are available.
- Staging Turnstile is enabled. The widget's challenge may not complete in headless automation;
  use the Turnstile unit tests and validate real-browser claims when changing the widget/domain.
- Legal/counsel review, mailbox/Email Routing setup, DMCA registration, and public-launch content
  decisions remain external.
- Production resources are not created.
