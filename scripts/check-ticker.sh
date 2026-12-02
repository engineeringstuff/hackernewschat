#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/account.sh"
require_cloudflare_account
environment="${1:-staging}"
config="wrangler.${environment}.toml"
database="hackernewschat-${environment}"

output="$(
  npx wrangler d1 execute "$database" \
    --remote \
    --config "$config" \
    --json \
    --command "SELECT value FROM cursor WHERE name = 'heartbeat'"
)"

printf '%s' "$output" | node -e '
let input = "";
process.stdin.on("data", (chunk) => {
  input += chunk;
});
process.stdin.on("end", () => {
  const payload = JSON.parse(input);
  const value = payload?.[0]?.results?.[0]?.value;
  const age = Math.floor(Date.now() / 1000) - Number(value);
  if (!Number.isFinite(age) || age > 180) {
    console.error(`ticker heartbeat is stale or missing (age=${age}s)`);
    process.exit(1);
  }
  console.log(`ticker heartbeat age: ${age}s`);
});
'
