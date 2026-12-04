#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/account.sh"
require_cloudflare_account

target="${1:-all}"

case "$target" in
  staging | production | all) ;;
  *)
    echo "usage: $0 staging|production|all" >&2
    exit 2
    ;;
esac

for environment in staging production; do
  if [[ "$target" != "all" && "$target" != "$environment" ]]; then
    continue
  fi

  config="wrangler.${environment}.toml"
  echo "Setting secrets in ${config}"

  npx wrangler secret put PAIRING_HMAC_SECRET --config "$config"
  npx wrangler secret put TOKEN_HMAC_SECRET --config "$config"
  npx wrangler secret put CLICK_HMAC_SECRET --config "$config"
  site_key="$(sed -n 's/^[[:space:]]*TURNSTILE_SITE_KEY[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$config" | head -1)"
  if [[ -n "$site_key" ]]; then
    npx wrangler secret put TURNSTILE_SECRET_KEY --config "$config"
  fi
  npx wrangler secret put VAPID_PUBLIC_KEY --config "$config"
  npx wrangler secret put VAPID_PRIVATE_KEY --config "$config"
  npx wrangler secret put VAPID_SUBJECT --config "$config"
  if grep -Eq "^[[:space:]]*ALERT_EMAIL_TO[[:space:]]*=" "$config"; then
    npx wrangler secret put POSTMARK_TOKEN --config "$config"
  fi
  if grep -Eq '^[[:space:]]*TOPIC_CLASSIFY_ENABLED[[:space:]]*=[[:space:]]*"1"' "$config" &&
    ! grep -Eq '^[[:space:]]*TOPIC_CLASSIFIER[[:space:]]*=[[:space:]]*"keywords"' "$config"; then
    npx wrangler secret put TYPESAFE_API_KEY --config "$config"
  fi
done
