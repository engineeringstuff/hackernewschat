#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/account.sh"
require_cloudflare_account
environment="${1:-staging}"
config="wrangler.${environment}.toml"
list="$(npx wrangler secret list --config "$config" --format json 2>/dev/null || true)"
missing=0

for name in TOKEN_HMAC_SECRET PAIRING_HMAC_SECRET CLICK_HMAC_SECRET VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT POSTMARK_TOKEN; do
  if ! printf '%s' "$list" | grep -q "\"name\"[[:space:]]*:[[:space:]]*\"${name}\""; then
    echo "${config}: missing secret ${name}" >&2
    missing=1
  fi
done

site_key="$(sed -n 's/^[[:space:]]*TURNSTILE_SITE_KEY[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$config" | head -1)"
turnstile_secret=0
if printf '%s' "$list" | grep -q "\"name\"[[:space:]]*:[[:space:]]*\"TURNSTILE_SECRET_KEY\""; then
  turnstile_secret=1
fi

if [[ -n "$site_key" && "$turnstile_secret" -eq 0 ]]; then
  echo "${config}: TURNSTILE_SITE_KEY is set but TURNSTILE_SECRET_KEY is missing" >&2
  missing=1
elif [[ -z "$site_key" && "$turnstile_secret" -eq 1 ]]; then
  echo "${config}: TURNSTILE_SECRET_KEY is set but TURNSTILE_SITE_KEY is empty" >&2
  missing=1
fi

for var in ALERT_EMAIL_TO ALERT_EMAIL_FROM; do
  if ! grep -Eq "^[[:space:]]*${var}[[:space:]]*=[[:space:]]*\".+\"" "$config"; then
    echo "${config}: missing ${var}; email alerts are not configured" >&2
    missing=1
  fi
done

topic_enabled="$(sed -n 's/^[[:space:]]*TOPIC_CLASSIFY_ENABLED[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$config" | head -1)"
topic_classifier="$(sed -n 's/^[[:space:]]*TOPIC_CLASSIFIER[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$config" | head -1)"
if [[ "$topic_enabled" == "1" && "$topic_classifier" != "keywords" ]] &&
  ! printf '%s' "$list" | grep -q "\"name\"[[:space:]]*:[[:space:]]*\"TYPESAFE_API_KEY\""; then
  echo "${config}: TOPIC_CLASSIFY_ENABLED with the Jev classifier requires TYPESAFE_API_KEY" >&2
  missing=1
fi

if [[ "$missing" -ne 0 ]]; then
  exit 1
fi

echo "Required ${environment} secrets are present."
