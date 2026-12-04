#!/usr/bin/env bash
set -euo pipefail

npm audit --audit-level=high
npm run typecheck
npm run typecheck:e2e
npm run version:check
npm run headers:check
npm run wrangler:check
npm run check:resources
npm run check:licenses
for script in scripts/*.sh; do bash -n "$script"; done
npm run paths:check
npm run lint
npm run format:check
node scripts/check-public.mjs
npm run db:migrate:local
npm run test:coverage
npm run dry-run
npm run dry-run:staging
npm run dry-run:production
npm run test:e2e
