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
