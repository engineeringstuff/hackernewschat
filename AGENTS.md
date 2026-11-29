# Agent notes

Start with `PROJECT.md` for the project overview, architecture, invariants, and change workflow.

## Commands

- Validate everything: `npm run ci`
- Typecheck: `npm run typecheck`
- Lint: `npm run lint`
- Format: `npm run format`
- Sync generated SW cache/header files: `npm run paths:sync && npm run version:sync && npm run headers:sync`
- Sync Wrangler env files (after editing `config/wrangler-resources.json`): `npm run wrangler:sync`
- Sync SW public paths: `npm run paths:sync`
- Unit/integration tests: `npm test`; coverage gate: `npm run test:coverage`
- Playwright: `npm run test:e2e:install` once, then `npm run test:e2e` (also part of `npm run ci`)
- Local D1 migrations: `npm run db:migrate:local`
- Seed local R2 lists (dev server must be running): `npm run seed:lists`
- Seed the local D1 fixture: `npm run seed:d1`
- Waitlist demand evidence: `npm run waitlist:stats` / `waitlist:export`
- Local dev: `npm run dev` (8787) or `npm run dev:test` (9001)
- Deploy: `BASE_URL=... npm run deploy:staging|deploy:production` (prompts and migrates)
- Verify deployed: `BASE_URL=... npm run verify:staging|verify:production`
- Workers metrics: `SCRIPT_NAME=hackernewschat-staging npm run metrics:workers`
- Rollback: `npm run rollback:staging|rollback:production`

## Conventions

- GitHub Actions is currently manual-only (`workflow_dispatch`) until hosted billing is resolved;
  `npm run ci` is the required local gate. Deploys are manual. Do not add hosted deploy jobs.
- Keep security headers, TTLs, and cache policy centralised where possible.
- Use `src/shared/log.ts` for structured logs rather than raw `console.log`.
- Add unit tests under `test/`; Playwright specs live under `test/e2e/`.
- Update `public/sw-policy.js` only when adding a genuinely public cacheable route; private paths
  must remain excluded.
- Never commit `.dev.vars`, secrets, `.wrangler/`, `dist/`, or test artifacts.
- Update the design notes in `docs/archive/02. PLAN.md` when behavior or tooling diverges.
