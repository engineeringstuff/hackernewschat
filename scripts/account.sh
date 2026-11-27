#!/usr/bin/env bash

require_cloudflare_account() {
  if [[ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]]; then
    echo "Set CLOUDFLARE_ACCOUNT_ID to the target Cloudflare account before running this command." >&2
    echo "Use 'npx wrangler whoami' to list available accounts." >&2
    exit 1
  fi

  echo "Cloudflare account: ${CLOUDFLARE_ACCOUNT_ID}"
}
