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
database="hackernewschat-${environment}"
source "$(dirname "$0")/lock.sh"
acquire_deploy_lock

node scripts/check-resources.mjs "$environment"
bash scripts/check-secrets.sh "$environment"

read -r -p "Deploy to ${environment}? [y/N] " answer
if [[ ! "$answer" =~ ^[Yy]$ ]]; then
  exit 1
fi

build_sha="$(git rev-parse HEAD)"
if [[ -n "$(git status --porcelain --untracked-files=all)" ]]; then
  build_sha="${build_sha}-dirty"
  echo "Warning: deploying a dirty worktree as ${build_sha}" >&2
fi
npx wrangler d1 migrations apply "$database" --remote --config "$config"
npx wrangler deploy --config "$config" --var BUILD_SHA:"$build_sha"

if [[ -n "${BASE_URL:-}" ]]; then
  EXPECTED_ENVIRONMENT="$environment" BASE_URL="$BASE_URL" bash scripts/smoke.sh
else
  echo "Set BASE_URL to run the post-deploy smoke test."
fi

if [[ "$environment" == "production" && -n "${BASE_URL:-}" ]]; then
  if BASE_URL="$BASE_URL" node scripts/indexnow-submit.mjs; then
    echo "IndexNow submission complete."
  else
    echo "Warning: IndexNow submission failed; the deploy is still live." >&2
  fi
fi
