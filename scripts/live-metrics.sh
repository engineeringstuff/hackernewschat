#!/usr/bin/env bash
set -euo pipefail

: "${CLOUDFLARE_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID}"
environment="${1:-staging}"
config="wrangler.${environment}.toml"
database="hackernewschat-${environment}"

npx wrangler d1 execute "$database" \
  --remote \
  --config "$config" \
  --json \
  --command "SELECT event, bucket, SUM(count) AS count FROM live_metrics GROUP BY event, bucket ORDER BY event, bucket;" |
  node -e '
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const payload = JSON.parse(input);
  const rows = payload?.[0]?.results ?? [];
  console.log(JSON.stringify(rows, null, 2));
  console.log("M4 gate: new_comment_age should be below 3 minutes at p95; inspect buckets before investing in a WebSocket relay.");
});
'
