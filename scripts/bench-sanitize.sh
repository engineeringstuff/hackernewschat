#!/usr/bin/env bash
set -euo pipefail

npx vitest run test/sanitize.bench.test.ts --reporter=verbose
