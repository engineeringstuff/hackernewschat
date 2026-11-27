#!/usr/bin/env bash
set -euo pipefail

npx vitest run test/sanitise.bench.test.ts --reporter=verbose
