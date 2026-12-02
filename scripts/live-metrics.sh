#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/account.sh"
require_cloudflare_account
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
  const order = ["lt100","lt250","lt500","lt1000","lt3000","lt10000","lt60000","lt180000","lt300000","gte300000"];
  const age = rows.filter((row) => row.event === "new_comment_age").sort((a,b) => order.indexOf(a.bucket) - order.indexOf(b.bucket));
  const total = age.reduce((sum, row) => sum + Number(row.count ?? 0), 0);
  let running = 0;
  let p95 = null;
  for (const row of age) {
    running += Number(row.count ?? 0);
    if (total > 0 && running / total >= 0.95) { p95 = row.bucket; break; }
  }
  console.log(`new_comment_age p95 bucket: ${p95 ?? "insufficient data"}`);
  console.log("M4 gate: do not build a WebSocket relay unless p95 age exceeds the lt180000/lt300000 boundary after real-user traffic.");
});
'
