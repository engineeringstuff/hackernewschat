#!/usr/bin/env bash
set -euo pipefail

if [[ -f .dev.vars ]]; then
  exit 0
fi

cat > .dev.vars <<'ENV'
TOKEN_HMAC_SECRET=dev-only-token-secret-change-me
PAIRING_HMAC_SECRET=dev-only-pairing-secret-change-me
CLICK_HMAC_SECRET=dev-only-click-secret-change-me
ENV

echo "Created local .dev.vars with development-only HMAC secrets."
