# Hack and Chat

[Source on GitHub](https://github.com/engineeringstuff/hackernewschat)

Unofficial Hacker News client - receive Push Notifications on replies. Posting stays on Hacker News;
reply actions deep-link there.

**Live:** [hackandchat.com](https://hackandchat.com). **Staging:** [test.hackandchat.com](https://test.hackandchat.com). The old staging host redirects to production.

![Hack and Chat home](docs/screenshots/home-light.png)

<p>
  <img src="docs/screenshots/home-dark.png" width="49%" alt="Hack and Chat home in dark mode">
  <img src="docs/screenshots/inbox-light.png" width="49%" alt="Hack and Chat inbox">
</p>

![Hack and Chat item page in reading mode](docs/screenshots/item-reading.png)

## Why not just use Hacker News?

Use Hacker News if you only want to read and post there. Hack and Chat is for the parts HN does not
provide: a no-login reply inbox, optional push notifications, and live comment updates on open
threads. It never posts, votes, or submits on your behalf; reply and vote actions open Hacker News.
It is not affiliated with YC.

## What it adds

The reading experience stays simple; the project adds:

- Server-rendered lists and comment trees with explicit cache/ETag handling.
- A no-login claim flow: prove control of an HN profile by adding a short verification token to your
  profile, then receive replies in a private inbox.
- Per-device sessions, pairing codes, recovery, export, and account deletion.
- Optional Web Push with title-only defaults, opt-in snippets, per-device revoke, and signed
  one-time click attribution.
- Watch a story for 7 days and get one batched digest every 15 minutes when it has new comments;
  reply notifications stay immediate.
- Live comment updates by polling, with a “new comments” affordance instead of forced scrolling.
- No third-party analytics, advertising, or tracking. First-party live-polling timings are stored as
  aggregate buckets with no identifiers.

The interface calls an internal claim a “linked username” and pairing “adding a device”. Routes,
schema, and API names retain the shorter claim/pair terms.

## How it works

```text
Browser
  -> Worker (Hono SSR/API)
       -> Cache API + R2 list snapshots
       -> D1 (claims, sessions, inbox, push state)
       -> Hacker News Firebase API / Algolia Search
  -> Service worker (public-only cache, offline shell, push display)

Cron -> Ticker Durable Object -> Algolia/Firebase -> D1 notifications
     -> push Queue -> Web Push provider -> browser
     -> retention/prune -> D1
```

The Worker renders pages and serves cached read APIs. A Durable Object scans recent comments on a
schedule, matches them to claimed comments and stories, and writes inbox notifications. Push is
opt-in and only for verified claims.

## Why this stack?

The read path is deliberately small: one Worker, the Cache API, R2 list snapshots, and Hacker News
as upstream. Claims, inbox, watched threads, push, and live polling add D1, Queues, and a Durable
Object because they need durable identity, delivery retries, and scheduled work.

## Local development

Requirements:

- Node.js 22.12+ (`.nvmrc`)
- npm 11+
- A Cloudflare account with a Workers Paid plan for remote deployment; no account is needed for
  local development
- `rsvg-convert` only for regenerating PNG icons

```sh
npm install
npm run db:migrate:local
npm run dev
```

Open `http://127.0.0.1:8787`. With the dev server running, populate list snapshots:

```sh
npm run seed:lists
# or: LIMIT=60 npm run seed:lists
```

Optional local fixture:

```sh
npm run seed:d1
```

The development server creates local-only HMAC and VAPID secrets in `.dev.vars`; do not commit it.

## Testing

```sh
npm run ci                  # typecheck, lint, format, generated checks, coverage, Playwright
npm test                    # Vitest in the Workers runtime
npm run test:coverage       # coverage report + thresholds
npm run test:e2e:install    # once per machine
npm run test:e2e
npm run load-test           # includes list, item, meta, and comment-summary paths
```

`npm run ci` is the required local gate. Vitest runs in the Workers runtime; Playwright covers the
main browser and service-worker flows. `npm run coverage:public` and `npm run coverage:sw` report
page-level `app.js` and `sw.js` coverage; they are diagnostics, not CI thresholds.

CI is local-only in this repository. Hosted GitHub Actions is not enabled; deploys remain manual.

## Deploying your own instance

The checked-in [`config/wrangler-resources.json`](config/wrangler-resources.json) contains the
maintainer's staging D1 ID and Turnstile site key, and
[`scripts/sync-wrangler.mjs`](scripts/sync-wrangler.mjs) hardcodes the project's custom domains.
Replace both before deploying your own instance.

You need a Cloudflare account with a Workers Paid plan, an authenticated `wrangler` session, and a
domain you can attach as a Workers custom domain. Provisioning creates billable resources and
prompts before doing anything:

```sh
CLOUDFLARE_ACCOUNT_ID=... npm run provision -- staging
# copy the returned D1 ID into config/wrangler-resources.json
# edit the customDomain values in scripts/sync-wrangler.mjs
npm run wrangler:sync
node scripts/check-resources.mjs staging
npm run secrets -- staging
```

Then:

```sh
CLOUDFLARE_ACCOUNT_ID=4e075bb250825fd98ebd5b8a17859973 BASE_URL=https://test.hackandchat.com npm run deploy:staging
CLOUDFLARE_ACCOUNT_ID=4e075bb250825fd98ebd5b8a17859973 BASE_URL=https://test.hackandchat.com npm run verify:staging
CLOUDFLARE_ACCOUNT_ID=4e075bb250825fd98ebd5b8a17859973 BASE_URL=https://hackandchat.com npm run deploy:production
CLOUDFLARE_ACCOUNT_ID=4e075bb250825fd98ebd5b8a17859973 BASE_URL=https://hackandchat.com npm run verify:production
```

Production is provisioned at `https://hackandchat.com`; staging is `https://test.hackandchat.com`
with its own resources. The old `hnchat.mirrexa.ai` host redirects to production.

`npm run rollback:staging` and the D1 Time Travel drill are documented in
[`docs/07. OPERATIONS.md`](docs/07.%20OPERATIONS.md). Do not point the restore drill at production.

## Limitations

- Unofficial and unaffiliated with Y Combinator or Hacker News. The project does not post, vote, or
  submit on your behalf; reply and vote actions open Hacker News.
- Live comment updates use polling (meta + incremental + conditional refresh); the inbox is
  notification-driven.
- Push delivery and Turnstile still need validation across real browsers/providers and iOS/iPadOS
  installed PWAs before a public launch.
- The project re-displays public HN stories and comments. See
  [`docs/05. LEGAL-GATES.md`](docs/05.%20LEGAL-GATES.md) for the content, trademark, privacy, and
  takedown posture.
- There is no public push admin dashboard or provider-specific paging integration.
- Public launch is not cleared. See [`RELEASE.md`](RELEASE.md) for domain, mail, provider, and legal
  gates.

## Design and operations notes

- [`PROJECT.md`](PROJECT.md) — architecture, invariants, and contributor workflow.
- [`docs/07. OPERATIONS.md`](docs/07.%20OPERATIONS.md) — deployment, retention, alerts, runbook.
- [`docs/05. LEGAL-GATES.md`](docs/05.%20LEGAL-GATES.md) — content/trademark/privacy gates.

## Releasing

See [`RELEASE.md`](RELEASE.md) for the public-launch checklist, domain/mailbox gates, live-provider
validation, and legal sign-off.

## Contributing and security

See [`CONTRIBUTING.md`](CONTRIBUTING.md), [`SECURITY.md`](SECURITY.md), and
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Run `npm run ci` before opening a pull request; deploys
are manual.

## License

MIT. See [`LICENSE`](LICENSE).
