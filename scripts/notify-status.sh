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
  --command "SELECT name, value FROM cursor WHERE name IN ('heartbeat','notify_last_success','notify_tail_at','last_prune_at'); SELECT COUNT(*) AS pending FROM notify_pending; SELECT COUNT(*) AS dlq FROM notify_dlq; SELECT COUNT(*) AS notifications FROM notifications; SELECT COUNT(*) AS push_active FROM push_subs WHERE disabled_at IS NULL; SELECT COUNT(*) AS push_disabled FROM push_subs WHERE disabled_at IS NOT NULL; SELECT COALESCE(SUM(suppressed),0) AS push_suppressed FROM cap_counters WHERE kind = 'push_hour' AND day = date('now');" |
  node -e '
let input = "";
process.stdin.on("data", (chunk) => {
  input += chunk;
});
process.stdin.on("end", () => {
  const payload = JSON.parse(input);
  const now = Math.floor(Date.now() / 1000);
  const cursors = Object.fromEntries(
    (payload?.[0]?.results ?? []).map((row) => [row.name, Number(row.value)])
  );
  const lag = cursors.notify_last_success
    ? now - cursors.notify_last_success
    : null;
  console.log(JSON.stringify({
    cursors,
    notifyLagSeconds: lag,
    pending: payload?.[1]?.results?.[0]?.pending ?? null,
    dlq: payload?.[2]?.results?.[0]?.dlq ?? null,
    notifications: payload?.[3]?.results?.[0]?.notifications ?? null,
    pushActive: payload?.[4]?.results?.[0]?.push_active ?? null,
    pushDisabled: payload?.[5]?.results?.[0]?.push_disabled ?? null,
    pushSuppressedToday: payload?.[6]?.results?.[0]?.push_suppressed ?? null
  }, null, 2));
});
'
