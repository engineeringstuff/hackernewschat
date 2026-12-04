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

ensure_vapid() {
  local has_public=0
  local has_private=0
  if grep -q "^VAPID_PUBLIC_KEY=" .dev.vars; then
    has_public=1
  fi
  if grep -q "^VAPID_PRIVATE_KEY=" .dev.vars; then
    has_private=1
  fi

  if ((has_public != has_private)); then
    echo "Refusing to mix generated and existing VAPID keys in .dev.vars." >&2
    echo "Remove both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, then rerun this script." >&2
    exit 1
  fi

  if ((has_public)); then
    return
  fi

  local generated
  local public_key
  local private_key
  generated="$(node scripts/generate-vapid.mjs --env --subject "mailto:test@example.com")"
  public_key="$(printf '%s\n' "$generated" | sed -n 's/^VAPID_PUBLIC_KEY=//p')"
  private_key="$(printf '%s\n' "$generated" | sed -n 's/^VAPID_PRIVATE_KEY=//p')"

  if [[ -z "$public_key" || -z "$private_key" ]]; then
    echo "Failed to generate a VAPID key pair." >&2
    exit 1
  fi

  ensure_var VAPID_PUBLIC_KEY "$public_key"
  ensure_var VAPID_PRIVATE_KEY "$private_key"
}

ensure_var TOKEN_HMAC_SECRET "dev-only-token-secret-change-me"
ensure_var PAIRING_HMAC_SECRET "dev-only-pairing-secret-change-me"
ensure_var CLICK_HMAC_SECRET "dev-only-click-secret-change-me"
ensure_var TOPIC_CLASSIFY_ENABLED "0"
ensure_var TOPIC_CLASSIFIER "jev"
ensure_vapid
ensure_var VAPID_SUBJECT "mailto:test@example.com"

echo "Ensured local .dev.vars has development-only secrets."
