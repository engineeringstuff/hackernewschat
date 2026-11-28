# Hack and Chat

An unofficial, read-only Hacker News client with a no-login reply inbox and optional Web Push.
Posting stays on Hacker News; reply actions deep-link there.

**Staging demo:** [hnchat.mirrexa.ai](https://hnchat.mirrexa.ai)  
**Planned production domain:** `hackandchat.com` (not yet attached to Cloudflare)

![Hack and Chat home](docs/screenshots/home-light.png)

<p>
  <img src="docs/screenshots/home-dark.png" width="49%" alt="Hack and Chat home in dark mode">
  <img src="docs/screenshots/inbox-light.png" width="49%" alt="Hack and Chat inbox">
</p>

![Hack and Chat item page with live comments](docs/screenshots/item-live.png)

## Why not just use Hacker News?

Use Hacker News if you only want to read and post there. Hack and Chat is for the parts HN does not
provide: a no-login reply inbox, optional push notifications, and live comment updates on open
threads. It never posts, votes, or submits on your behalf, and it is not affiliated with YC.

## Why

Hacker News is excellent at reading and terrible at notifying you when someone replies to you. This
project keeps the reading experience simple and adds an inbox without asking for an HN password or
posting on your behalf.

- Server-rendered lists and comment trees with explicit cache/ETag handling.
- A no-login claim flow: prove control of an HN profile by adding a short verification token to your
  profile, then receive replies in a private inbox.
- Per-device sessions, pairing codes, recovery, export, and account deletion.
- Optional Web Push with title-only defaults, opt-in snippets, per-device revoke, and signed
  one-time click attribution.
- Live comment updates by polling, with a “new comments” affordance instead of forced scrolling.
- No analytics, advertising, or third-party tracking.

## How it works

```text
Browser
  -> Worker (Hono SSR/API)
       -> Cache API + R2 list snapshots
       -> D1 (claims, sessions, inbox, push state)
       -> KV (waitlist)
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
as upstream. Claims, inbox, push, and live polling add D1, KV, Queues, and Durable Objects because
they need durable identity, delivery retries, and scheduled work.

If you only want a read-only HN client, ignore those optional layers and deploy the routes, cache,
and R2 snapshot pieces. The extra infrastructure is isolated to the inbox/push product surface rather
than required to render stories and comments. The contributor guide documents the boundaries.

## Local development

Requirements:

- Node.js 22.12+ (`.nvmrc`)
- npm 11+
- Cloudflare Workers Paid account only for remote deployment; local development works without it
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

Run `npm run ci` for the current test and coverage gate. Browser `app.js` and `sw.js` are covered by
Playwright; `public/sw-policy.js` is also line-instrumented.

CI runs locally with `npm run ci` and on GitHub Actions for pushes and pull requests. The workflow
never deploys; staging and production deploys remain manual.

## Deploying

The staging and production configuration is generated from
[`config/wrangler-resources.json`](config/wrangler-resources.json). Provisioning creates billable
Cloudflare resources and prompts before doing anything:

```sh
CLOUDFLARE_ACCOUNT_ID=... npm run provision
# paste the returned D1/KV IDs into config/wrangler-resources.json
npm run wrangler:sync
npm run check:resources
npm run secrets
```

Then:

```sh
BASE_URL=https://hnchat.mirrexa.ai npm run deploy:staging
BASE_URL=https://hnchat.mirrexa.ai npm run verify:staging
```

Production is planned at `https://hackandchat.com`; the domain still needs to be attached to the
Cloudflare zone and provisioned. Existing staging/development resource names retain the legacy
`hackernewschat` prefix.

`npm run rollback:staging` and the D1 Time Travel drill are documented in
[`docs/07. OPERATIONS.md`](docs/07.%20OPERATIONS.md). Do not point the restore drill at production.

## Limitations

- Unofficial and unaffiliated with Y Combinator or Hacker News. The project does not post, vote, or
  submit on your behalf.
- Live comment updates use polling (meta + incremental + conditional refresh); the inbox is
  notification-driven.
- Push delivery and Turnstile still need validation across real browsers/providers and iOS/iPadOS
  installed PWAs before a public launch.
- The project re-displays public HN stories and comments. No written HN/YC permission has been
  obtained; this is an accepted product risk, not legal clearance. Counsel review, takedown/DMCA
  setup, and the planned production domain are still pending. See
  [`docs/05. LEGAL-GATES.md`](docs/05.%20LEGAL-GATES.md).
- There is no public push admin dashboard or provider-specific paging integration.

## Design and operations notes

- [`PROJECT.md`](PROJECT.md) — architecture, invariants, and contributor workflow.
- [`docs/07. OPERATIONS.md`](docs/07.%20OPERATIONS.md) — deployment, retention, alerts, runbook.
- [`docs/05. LEGAL-GATES.md`](docs/05.%20LEGAL-GATES.md) — content/trademark/privacy gates.

## Releasing

See [`RELEASE.md`](RELEASE.md) for the public-launch checklist, domain/mailbox gates, live-provider
validation, and legal sign-off.

## Contributing and security

See [`CONTRIBUTING.md`](CONTRIBUTING.md), [`SECURITY.md`](SECURITY.md), and
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Please keep deployment manual; CI only validates changes.

## License

MIT. See [`LICENSE`](LICENSE).
