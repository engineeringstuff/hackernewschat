#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ! -f .dev.vars ]]; then
  echo "Missing .dev.vars." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source .dev.vars
set +a

if [[ -z "${TYPESAFE_API_KEY:-}" ]]; then
  echo "Set TYPESAFE_API_KEY in .dev.vars to run the live calibration set." >&2
  exit 1
fi

TOPIC_CALIBRATE=1 npx vitest run --config vitest.calibrate.config.ts test/topics-calibrate.test.ts
