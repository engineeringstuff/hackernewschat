#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/account.sh"
require_cloudflare_account

for environment in staging production; do
  config="wrangler.${environment}.toml"
  echo "Setting secrets in ${config}"

  npx wrangler secret put PAIRING_HMAC_SECRET --config "$config"
  npx wrangler secret put TOKEN_HMAC_SECRET --config "$config"
  npx wrangler secret put CLICK_HMAC_SECRET --config "$config"
  npx wrangler secret put TURNSTILE_SECRET_KEY --config "$config"
  npx wrangler secret put VAPID_PUBLIC_KEY --config "$config"
  npx wrangler secret put VAPID_PRIVATE_KEY --config "$config"
  npx wrangler secret put VAPID_SUBJECT --config "$config"
done
