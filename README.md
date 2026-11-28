# hackernewschat

An unofficial, read-only Hacker News client with a no-login reply inbox and optional Web Push.
Posting stays on HN; reply actions deep-link there.

The normative product and architecture plan is [`docs/02. PLAN.md`](docs/02.%20PLAN.md). This
repository currently contains the project scaffold and the M0 read-path foundation; claims, inbox,
push, and live polling are tracked as follow-up milestones. The remaining M0 gates are tracked in
[`docs/04. M0-EXIT.md`](docs/04.%20M0-EXIT.md). M1 implementation status is in [`docs/06. M1-STATUS.md`](docs/06.%20M1-STATUS.md). Legal gates and
no-cost hardening options are in [`docs/05. LEGAL-GATES.md`](docs/05.%20LEGAL-GATES.md). The
operational runbook is [`docs/07. OPERATIONS.md`](docs/07.%20OPERATIONS.md).

The intended deployment is a **private, single-user tool**. The waitlist and public-pilot demand
gate is replaced by the operator’s two-week self-use trial. Put the staging site behind Cloudflare
Access for the private posture; do not treat that as permission for a public launch.

Legal pages are live at `/privacy`, `/terms`, `/security`, `/dmca`, and
`/.well-known/security.txt`. Contacts: `hello@hackernewschat.com`, `security@hackernewschat.com`,
`abuse@hackernewschat.com`, and `dmca@hackernewschat.com`. The operator selected a personal-use
risk posture without written HN/YC content permission or trademark clearance; see
`docs/05. LEGAL-GATES.md`. Before public launch, complete the DMCA agent registration, mailbox
setup, content/terms review, and a trademark decision.

## Requirements

- Node.js 22.12+ (`.nvmrc`)
- npm 11+
- A Cloudflare Workers Paid account for staging/production, authenticated with `npx wrangler login`
- `rsvg-convert` only if you want to regenerate PNG icons

## Quick start

```sh
npm install
npm run db:migrate:local
npm run dev
```

Open `http://127.0.0.1:8787`. The ranked lists read snapshots from local R2. With the dev server
running, populate them from Hacker News:

```sh
npm run seed:lists
```

Limit the seed size with `LIMIT=60 npm run seed:lists`, or point at another port with
`BASE_URL=http://127.0.0.1:9001 npm run seed:lists`. Load the local D1 fixture (a sample claim and
notification) with `npm run seed:d1`.

## Common commands

| Command                                   | Purpose                                       |
| ----------------------------------------- | --------------------------------------------- |
| `npm run dev`                             | Local Wrangler dev server on port 8787        |
| `npm run dev:test`                        | Local dev server on port 9001 for Playwright  |
| `npm run typecheck`                       | TypeScript check                              |
| `npm run lint`                            | ESLint                                        |
| `npm run format` / `npm run format:check` | Prettier                                      |
| `npm test`                                | Vitest/Workers unit and integration tests     |
| `npm run test:e2e:install`                | Install the Chromium Playwright browser       |
| `npm run test:e2e`                        | Playwright SW, push, and accessibility tests  |
| `npm run db:migrate:local`                | Apply D1 migrations locally                   |
| `npm run seed:lists`                      | Build local R2 list snapshots from HN         |
| `npm run seed:d1`                         | Load the local D1 fixture                     |
| `npm run smoke`                           | Smoke test a deployed `BASE_URL`              |
| `npm run drill:local`                     | Exercise local D1 export/import restore       |
| `BASE_URL=... npm run verify:staging`     | Check resources, smoke, and load-test staging |
| `SCRIPT_NAME=... npm run metrics:workers` | Show Workers request/CPU metrics              |
| `npm run waitlist:stats`                  | Show waitlist demand statistics               |
| `npm run waitlist:export`                 | Export waitlist emails as CSV                 |
| `npm run icons`                           | Regenerate PNG icons from `public/icon.svg`   |
| `npm run version:sync`                    | Regenerate the SW cache version/update marker |
| `npm run headers:sync`                    | Regenerate `public/_headers` from config      |
| `npm run wrangler:sync`                   | Regenerate the Wrangler environment configs   |
| `npm run paths:sync`                      | Regenerate the SW public-path allowlist       |
| `npm run ci`                              | Run the full local CI sequence                |

There is deliberately no GitHub Actions workflow. GitHub Actions has not been enabled, and no
hosted CI or deploy job is checked in. Run `npm run ci` locally or from your own runner. Install the
Playwright browser once with `npm run test:e2e:install`.

## Cloudflare resources

Create the remote resources once. Set `CLOUDFLARE_ACCOUNT_ID` first. This can incur Cloudflare
charges and prompts before doing anything:

```sh
npm run provision
```

The script creates the selected environment's D1 database, R2 bucket, KV namespace, and push
queues (including DLQs). It prints the D1/KV IDs to paste into
`config/wrangler-resources.json`. Then regenerate and verify the configuration:

```sh
npm run wrangler:sync
```

```sh
npm run check:resources
```

The deploy wrappers run the same guard before deploying.

Set the secrets:

```sh
npm run secrets
```

Secrets expected by the Worker are listed in `.dev.vars.example`:

- `PAIRING_HMAC_SECRET`
- `TOKEN_HMAC_SECRET`
- `CLICK_HMAC_SECRET`
- `TURNSTILE_SECRET_KEY`
- `VAPID_PUBLIC_KEY`
- `VAPID_PRIVATE_KEY`
- `VAPID_SUBJECT`

Generate strong HMAC secrets with `openssl rand -base64 32`. VAPID keys can be generated with a
compatible web-push tool; keep the private key out of source control.

## Deploying

```sh
BASE_URL=https://staging.example.com npm run deploy:staging
BASE_URL=https://example.com npm run deploy:production
```

Each wrapper prompts before changing anything, verifies resource IDs, applies the remote D1
migration, deploys, and runs a health/list/waitlist smoke test when `BASE_URL` is set. Use
`npm run dry-run`, `npm run dry-run:staging`, and `npm run dry-run:production` to check bundles
without deploying.

Roll back the previous Worker version with:

```sh
npm run rollback:staging
npm run rollback:production
```

The deploy scripts do not tag or push anything. Run them manually when you have verified the
change. No hosted CI or deploy workflow is used.

## Restore drill

D1 Time Travel is the backup path. To restore a staging database to a bookmark:

```sh
D1_DATABASE=hackernewschat-staging D1_BOOKMARK=<bookmark> npm run drill:restore
```

Run the drill against staging, never production. Use `wrangler d1 time-travel info` to list
bookmarks.

## Testing

- Vitest runs unit/integration tests inside the Workers runtime with D1 migrations applied.
- HN adapters are covered with recorded-style mocked responses; no live HN calls are required.
- Sanitiser tests include a malicious-input fuzz corpus and a 2,000-comment benchmark.
- Playwright covers the service-worker cache policy, notification smoke, and axe accessibility
  checks.

## Layout

```text
src/worker/      Hono app, routes, cache, rendering, Queue, Cron
src/ticker/      Ticker Durable Object
src/shared/      HN adapters, sanitizer, config, crypto, logging, waitlist
migrations/      D1 schema
fixtures/        Local seed data (D1)
public/          PWA assets, service worker, styles, icons, offline page
scripts/         Local CI, provisioning, seeding, secrets, restore drill, icons
test/            Vitest and Playwright tests
```

## Current status

Implemented: read-only list and item routes, list snapshots, HN adapters with retries/timeouts,
sanitiser, cache/ETag, PWA shell, waitlist, D1 schema, staging deployment, Ticker heartbeat, and
deployed CPU/load verification. M1 adds claims, pairing, profile verification, claimed
comment/story backfill, Ticker notification ingestion, private inbox, read/dismiss/restore,
preferences/mutes, devices, and account export/purge. See `docs/06. M1-STATUS.md` for the current
limits.

Still ahead: push delivery (M2), live polling (M3), QR-code pairing, paging-provider integration,
and the public-launch legal gates in `docs/05. LEGAL-GATES.md`. M1 includes verified-claim recovery with a
24-hour cooldown, retention/prune, optional Turnstile, bulk dismiss with undo, and a settings page.
The scaffold uses `@cloudflare/vitest-plugin`, the maintained successor to the deprecated
`@cloudflare/vitest-pool-workers`.
