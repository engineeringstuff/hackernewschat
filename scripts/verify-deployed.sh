#!/usr/bin/env bash
set -euo pipefail

environment="${1:-staging}"

case "$environment" in
  staging | production) ;;
  *)
    echo "usage: $0 staging|production" >&2
    exit 2
    ;;
esac

source "$(dirname "$0")/account.sh"
require_cloudflare_account

: "${BASE_URL:?Set BASE_URL to the deployed Worker origin}"

node scripts/check-resources.mjs "$environment"
bash scripts/check-secrets.sh "$environment"

BASE_URL="$BASE_URL" \
EXPECTED_ENVIRONMENT="$environment" \
EXPECT_PUSH=1 \
bash scripts/smoke.sh

BASE_URL="$BASE_URL" \
REQUESTS="${REQUESTS:-200}" \
CONCURRENCY="${CONCURRENCY:-20}" \
npm run load-test

bash scripts/check-ticker.sh "$environment"

cat <<'EOF'

Verification requests completed.
Next: collect Workers Logs/Analytics Engine CPU and request metrics for this window,
then run the D1 Time Travel restore drill against staging.
EOF
