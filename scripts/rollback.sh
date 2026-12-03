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

config="wrangler.${environment}.toml"

source "$(dirname "$0")/lock.sh"
acquire_deploy_lock

read -r -p "Roll back ${environment}? [y/N] " answer
if [[ ! "$answer" =~ ^[Yy]$ ]]; then
  exit 1
fi

npx wrangler rollback --config "$config" --message "Manual rollback of ${environment}"

if [[ -n "${BASE_URL:-}" ]]; then
  SKIP_INDEXNOW_CHECK=1 EXPECTED_ENVIRONMENT="$environment" BASE_URL="$BASE_URL" bash scripts/smoke.sh
fi
