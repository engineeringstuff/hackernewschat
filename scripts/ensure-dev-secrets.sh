#!/usr/bin/env bash
set -euo pipefail

touch .dev.vars

ensure_var() {
  local name="$1"
  local value="$2"
  if ! grep -q "^${name}=" .dev.vars; then
    printf '%s=%s\n' "$name" "$value" >> .dev.vars
  fi
}

ensure_var TOKEN_HMAC_SECRET "dev-only-token-secret-change-me"
ensure_var PAIRING_HMAC_SECRET "dev-only-pairing-secret-change-me"
ensure_var CLICK_HMAC_SECRET "dev-only-click-secret-change-me"
ensure_var VAPID_PUBLIC_KEY "BMcE6dkZJd03mnuFcSC_V8gPx1Xo0I8OHQhlQTz8eYu3H_2nPDF1JO2697GA68K36SWQF5VyesMrBhHgcQwtZyE"
ensure_var VAPID_PRIVATE_KEY "AcEDbd5NhDFT0oJR8e06fCTNC07eUcx-EguazzXFFP0"
ensure_var VAPID_SUBJECT "mailto:test@example.com"

echo "Ensured local .dev.vars has development-only secrets."
