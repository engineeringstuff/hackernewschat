# Contributing

Thanks for taking a look. This is a small, opinionated project; focused issues and pull requests are
more useful than broad rewrites.

## Setup

```sh
npm install
npm run db:migrate:local
npm run dev
```

With the dev server running, `npm run seed:lists` populates local list snapshots. See the README for
the full command list.

## Deploying your own copy

This repository targets the maintainer's Cloudflare account. Do not run the deploy or rollback
scripts against an account you do not own.

- Copy `config/wrangler-resources.example.json` to `config/wrangler-resources.json` and replace the
  D1 IDs, Turnstile site keys, and alert inbox with your own values.
- Worker names, custom domains, and the R2/queue naming pattern are defined in
  `scripts/sync-wrangler.mjs`; edit them for your account before running `npm run wrangler:sync`.
- `scripts/check-resources.mjs` also checks the maintainer's expected names and domains; update it
  for your fork.
- Set your own `HACKANDCHAT_ACCOUNT_ID` and `CLOUDFLARE_ACCOUNT_ID`, create the D1/R2/queue/Ticker
  resources, and review the generated `wrangler*.toml` files before deploying.

## Topics and calibration

- `npm run dev:test` (used by Playwright) enables topics with a fake `TYPESAFE_API_KEY`;
  classification and circuit-open logs are expected. Use `npm run dev` for the normal
  topics-disabled development environment.
- `npm run calibrate` sources `.dev.vars`, makes real TypeSafe/Jev API calls, and may incur provider
  cost or rate limits. Use your own key; never commit `.dev.vars` or a real key.
- `test/fixtures/topic-eval.json` contains short Hacker News titles as third-party test data; see
  `test/fixtures/NOTICE.md`. Do not add production data or article text to fixtures.
- Topic prompts and thresholds are public and best-effort; do not treat classification as a security
  boundary.

## Before opening a pull request

```sh
npm run ci
```

This runs typechecking, linting, formatting, generated-file checks, Vitest with coverage thresholds,
and Playwright. GitHub Actions is manual-only while hosted billing is unresolved; run the local
gate before opening a pull request. If you change HTML/cache output, bump `RENDER_VERSION`; if you change the service
worker policy/paths, run `npm run paths:sync && npm run version:sync`.

Guidelines:

- Keep private routes `no-store`, preserve CSRF/Origin/proof checks, and do not add private paths to
  the service-worker cache.
- Add migrations additively and update `test/migrations.test.ts`.
- Add tests for negative, expiry, replay, and failure paths when changing auth, push, or retention.
- Do not commit `.dev.vars`, secrets, `.wrangler/`, `dist/`, or test artifacts.
- Keep deployment manual. CI does not deploy.
- Explain user-visible behavior changes and link the relevant design notes.

## Security

Do not open a public issue for a vulnerability. Use GitHub Security Advisories; see
[`SECURITY.md`](SECURITY.md).
