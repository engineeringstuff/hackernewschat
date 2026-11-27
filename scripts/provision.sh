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

cat <<EOF
This creates remote Cloudflare resources for ${target} and may incur charges.
It requires an authenticated wrangler session and a paid Workers account.
EOF

read -r -p "Continue? [y/N] " answer
if [[ ! "$answer" =~ ^[Yy]$ ]]; then
  exit 1
fi

if [[ "$target" == "staging" || "$target" == "all" ]]; then
  npx wrangler d1 create hackernewschat-staging || true
  npx wrangler r2 bucket create hackernewschat-lists-staging || true
  npx wrangler kv namespace create hackernewschat-waitlist-staging || true
  npx wrangler queues create hackernewschat-push-staging || true
  npx wrangler queues create hackernewschat-push-dlq-staging || true
fi

if [[ "$target" == "production" || "$target" == "all" ]]; then
  npx wrangler d1 create hackernewschat-production || true
  npx wrangler r2 bucket create hackernewschat-lists-production || true
  npx wrangler kv namespace create hackernewschat-waitlist-production || true
  npx wrangler queues create hackernewschat-push-production || true
  npx wrangler queues create hackernewschat-push-dlq-production || true
fi

cat <<'EOF'

Copy the returned D1 database IDs and KV namespace IDs into
config/wrangler-resources.json, then run:

  npm run wrangler:sync
  npm run check:resources

Create the secrets with:

  npm run secrets
EOF
