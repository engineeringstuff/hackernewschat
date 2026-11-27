#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/account.sh"
require_cloudflare_account

: "${D1_DATABASE:?Set D1_DATABASE to the remote database name}"
: "${D1_BOOKMARK:?Set D1_BOOKMARK to the Time Travel bookmark}"

config="${D1_CONFIG:-wrangler.staging.toml}"

if [[ "$D1_DATABASE" != *-staging && "${ALLOW_PRODUCTION_RESTORE:-}" != "1" ]]; then
  echo "Refusing to restore ${D1_DATABASE}: use a *-staging database or set ALLOW_PRODUCTION_RESTORE=1." >&2
  exit 1
fi

cat <<EOF
This will restore the remote D1 database "${D1_DATABASE}" to bookmark "${D1_BOOKMARK}".
EOF

read -r -p "Continue? [y/N] " answer
if [[ ! "$answer" =~ ^[Yy]$ ]]; then
  exit 1
fi

source "$(dirname "$0")/lock.sh"
acquire_deploy_lock

npx wrangler d1 time-travel restore "$D1_DATABASE" --bookmark "$D1_BOOKMARK" --config "$config"
npx wrangler d1 execute "$D1_DATABASE" --remote --config "$config" --command \
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('claims', 'notifications', 'cursor');"
