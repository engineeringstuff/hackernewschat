#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/account.sh"
require_cloudflare_account

environment="${1:-}"
case "$environment" in
  staging | production) ;;
  *)
    echo "usage: $0 staging|production" >&2
    exit 2
    ;;
esac

npx wrangler d1 migrations apply "hackernewschat-${environment}" \
  --remote \
  --config "wrangler.${environment}.toml"
