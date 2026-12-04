# Hack and Chat

**Live:** [hackandchat.com](https://hackandchat.com) · **Staging:**
[test.hackandchat.com](https://test.hackandchat.com) ·
[About](https://hackandchat.com/about) ·
[Source on GitHub](https://github.com/engineeringstuff/hackernewschat) · MIT

Watch any HN thread and get one digest when it gets busy

An unofficial, open-source Hacker News companion — get notified on comment replies, and more.
Hacker News does not notify you when someone replies, so Hack and Chat gives you a private inbox
and optional Web Push instead.

It never asks for your Hacker News password, never posts or votes for you, and every reply/vote
action opens Hacker News. Not affiliated with Y Combinator.

![Hack and Chat home](docs/screenshots/home-light.png)

<p>
  <img src="docs/screenshots/home-dark.png" width="49%" alt="Hack and Chat home in dark mode">
  <img src="docs/screenshots/inbox-light.png" width="49%" alt="Hack and Chat inbox">
</p>

![Hack and Chat item page in reading mode](docs/screenshots/item-reading.png)

## What this is — and isn’t

Hack and Chat is a read-only Hacker News companion for the missing reply loop: a private inbox,
optional Web Push, watched threads, and live comment updates. The core notifier does not use an LLM.

It is not an official Hacker News client, a posting/voting tool, or a replacement for HN. Every
reply/vote action opens Hacker News. It is not affiliated with Y Combinator. Topics are an
optional beta layer, disabled by default.

## Why not just use Hacker News?

Use Hacker News to read and discuss. Use Hack and Chat for the missing reply loop:

- Link your public HN username by putting a short verification code in your profile — no password.
- Read replies in a private inbox.
- Opt into Web Push, or just check the inbox when you want.
- Watch a story for a batched update when it gets new comments.
- Follow a live thread while it is open.

It is deliberately read-only. Posting, voting, favorites, and submitting stay on Hacker News.

## What it adds

- Server-rendered lists and comment trees with explicit cache/ETag handling.
- A no-login username link flow: prove control of an HN profile, then receive replies in a private
  inbox.
- Per-device sessions, pairing codes, recovery, export, and account deletion.
- Optional Web Push with title-only defaults, opt-in snippets, per-device revoke, and signed
  one-time click attribution.
- Watch a story for 7 days and get one digest every 15 minutes when it has new comments; reply
  notifications stay immediate. Unwatch from the story or Settings.
- Follow a topic from its page for a batched digest when a page-1 story matches. Follows require a
  verified linked username and can be removed from the topic page.
- Live comment updates by polling, with a “new comments” affordance instead of forced scrolling.
- Collapsible comments and Replies sections, remembered locally in your browser.
- Native share with a copy-link fallback for stories and comments; mute noisy authors from the inbox
  (unmute in Settings).
- No ads or third-party analytics. First-party live-polling timings are stored as aggregate buckets
  with no identifiers.

The interface calls an internal claim a “linked username” and pairing “adding a device”. Routes,
schema, and API names retain the shorter claim/pair terms.

## Topics (beta, off by default)

Topic badges and per-topic digests are a separate beta experiment. When enabled, the app classifies
the titles of stories that reach topstories page 1, stores a score per topic, and can show badges and
send one digest per user/window. Verified users can follow a topic from its page; signed-out readers
get a benefits prompt. The default production flag is `TOPIC_CLASSIFY_ENABLED=0`; staging is enabled
for validation.

![Topic page with a Follow control](docs/screenshots/topic-follow.png)

### Why an LLM? Why not Algolia or keywords?

Algolia is a text index. It can retrieve stories matching a query and show query-time highlights, but
it does not provide a stored topic label or a calibrated per-topic score. The badge/notify path needs
“which of 17 topics does this title belong to, and how strongly?” for every page-1 story—not a list
of search hits.

Keywords are a real alternative, so we measured one. On the 102-title labeled fixture:

| Approach                     | Precision | Recall | Trade-off                                      |
| ---------------------------- | --------- | ------ | ---------------------------------------------- |
| Keyword rules (any match)    | 0.923     | 0.519  | Free/local, no vendor; misses semantic stories |
| Jev at 0.65 (badge default)  | 0.830     | 0.753  | Higher recall, lower precision                 |
| Jev at 0.80 (notify default) | 0.870     | 0.660  | More coverage at the notify threshold          |
| Jev at 0.95                  | 0.957     | 0.414  | Precision-first, much lower recall             |

This is a small hand-labeled set, not a benchmark. The keyword baseline is competitive on precision
but misses many open-source, policy, security, and startup stories. Jev is the chosen classifier
because it covers more of those semantic cases at the notify threshold. The keyword rules live only
in the calibration tests now—there is no shipped keyword classifier. The topic feature can be turned
off entirely with `TOPIC_CLASSIFY_ENABLED=0`.

### Data and cost

When Jev is enabled, only the **story title** is sent to the vendor; URLs, authors, comments, and
usernames are not. Scores are stored in D1 and covered by the topic retention windows in
[`docs/07. OPERATIONS.md`](docs/07.%20OPERATIONS.md). There are no ads or third-party analytics. The core
reply notifier never calls Jev.

Jev usage is exposed as request/input-output token counters in `/api/health` (with `HEALTH_TOKEN`) and
`npm run notify:status`. Dollar cost depends on the vendor rate; the app does not hardcode pricing.
`npm run calibrate` makes real provider calls and may incur cost. See
[`docs/08. TOPICS-DESIGN.md`](docs/08.%20TOPICS-DESIGN.md) for the classifier design and
[`docs/05. LEGAL-GATES.md`](docs/05.%20LEGAL-GATES.md) for content/legal context.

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

The read path is deliberately small: one Worker, the Cache API, R2 list snapshots, and Hacker News
as upstream. A Durable Object scans recent comments on a schedule, matches them to claimed comments
and stories, and writes inbox notifications. Push is opt-in and only for verified claims.

The no-login model is proof-based: a short code in your public HN profile proves control of the
username. The app never receives or stores your HN password.

## Local development

Requirements:

- Node.js 22.12+ (`.nvmrc`)
- npm 11+
- A Cloudflare account with a Workers Paid plan for remote deployment; no account is needed for
  local development
- `rsvg-convert` only for regenerating PNG icons and the social preview image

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
npm run load-test           # list, item, meta, and comment-summary paths
```

`npm run ci` is the required local gate. Vitest runs in the Workers runtime; Playwright covers the
main browser and service-worker flows. `npm run coverage:public` and `npm run coverage:sw` report
page-level `app.js` and `sw.js` coverage; they are diagnostics, not CI thresholds.

CI is local-only here. Hosted GitHub Actions is manual-only while billing is unresolved; deploys
remain manual.

## Self-hosting

You need a Workers Paid plan, an authenticated `wrangler` session, and a domain you can attach as a
Workers custom domain. Provisioning creates billable resources and prompts before doing anything.

The checked-in [`config/wrangler-resources.json`](config/wrangler-resources.json) and
[`scripts/sync-wrangler.mjs`](scripts/sync-wrangler.mjs) contain environment-specific resource IDs
and custom domains. Replace them before deploying your own instance.

Export `HACKANDCHAT_ACCOUNT_ID` with the same value as `CLOUDFLARE_ACCOUNT_ID`; deployment and
verification scripts refuse a mismatch.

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
CLOUDFLARE_ACCOUNT_ID=... BASE_URL=https://your-staging.example npm run deploy:staging
CLOUDFLARE_ACCOUNT_ID=... BASE_URL=https://your-staging.example npm run verify:staging
CLOUDFLARE_ACCOUNT_ID=... BASE_URL=https://your-domain.example npm run deploy:production
CLOUDFLARE_ACCOUNT_ID=... BASE_URL=https://your-domain.example npm run verify:production
```

`npm run rollback:staging` and the D1 Time Travel drill are documented in
[`docs/07. OPERATIONS.md`](docs/07.%20OPERATIONS.md). Do not point the restore drill at production.

## Limitations

- Unofficial and unaffiliated with Y Combinator or Hacker News. The project does not post, vote, or
  submit on your behalf; reply and vote actions open Hacker News.
- Live comment updates use polling (meta + incremental + conditional refresh); the inbox is
  notification-driven.
- Push delivery still needs validation across real browsers/providers and iOS/iPadOS installed
  PWAs before a public launch.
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
are manual. Forking to your own Cloudflare account requires replacing the resource config, worker
and domain names, and maintainer checks; do not deploy to the maintainer's account.

## License

MIT. See [`LICENSE`](LICENSE).
