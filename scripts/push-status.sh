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
  --command "SELECT COUNT(*) AS total, SUM(CASE WHEN disabled_at IS NULL THEN 1 ELSE 0 END) AS active, SUM(CASE WHEN disabled_at IS NOT NULL THEN 1 ELSE 0 END) AS disabled FROM push_subs; SELECT COALESCE(SUM(n),0) AS pushed, COALESCE(SUM(suppressed),0) AS suppressed FROM cap_counters WHERE kind IN ('push_hour','push_watch_hour') AND scope_id = strftime('%Y-%m-%dT%H','now'); SELECT COUNT(*) AS dlq FROM push_dlq;" |
  node -e '
let input = "";
process.stdin.on("data", (chunk) => {
  input += chunk;
});
process.stdin.on("end", () => {
  const payload = JSON.parse(input);
  const counts = payload?.[0]?.results?.[0] ?? {};
  const hour = payload?.[1]?.results?.[0] ?? {};
  const dlq = payload?.[2]?.results?.[0] ?? {};
  console.log(JSON.stringify({
    activeSubscriptions: counts.active ?? 0,
    disabledSubscriptions: counts.disabled ?? 0,
    totalSubscriptions: counts.total ?? 0,
    pushesThisHour: hour.pushed ?? 0,
    suppressedThisHour: hour.suppressed ?? 0,
    pushDlq: dlq.dlq ?? 0,
    queueDashboard: "Use the Cloudflare Queues dashboard/GraphQL for backlog and DLQ depth"
  }, null, 2));
});
'
