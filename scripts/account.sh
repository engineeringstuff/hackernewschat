#!/usr/bin/env bash

require_cloudflare_account() {
  if [[ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]]; then
    echo "Set CLOUDFLARE_ACCOUNT_ID to the target Cloudflare account before running this command." >&2
    echo "Use 'npx wrangler whoami' to list available accounts." >&2
    exit 1
  fi

  if [[ -z "${HACKANDCHAT_ACCOUNT_ID:-}" ]]; then
    echo "Set HACKANDCHAT_ACCOUNT_ID to the account that owns the hackandchat.com resources." >&2
    exit 1
  fi

  if [[ "${CLOUDFLARE_ACCOUNT_ID}" != "${HACKANDCHAT_ACCOUNT_ID}" ]]; then
    echo "CLOUDFLARE_ACCOUNT_ID must match HACKANDCHAT_ACCOUNT_ID." >&2
    exit 1
  fi

  echo "Cloudflare account: ${CLOUDFLARE_ACCOUNT_ID}"
}
