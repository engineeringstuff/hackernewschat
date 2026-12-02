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
  --command "SELECT name, value FROM cursor WHERE name IN ('heartbeat','notify_last_success','notify_tail_at','last_prune_at'); SELECT COUNT(*) AS pending FROM notify_pending; SELECT COUNT(*) AS dlq FROM notify_dlq; SELECT COUNT(*) AS notifications FROM notifications; SELECT COUNT(*) AS watch_pending FROM watch_pending; SELECT COUNT(*) AS push_active FROM push_subs WHERE disabled_at IS NULL; SELECT COUNT(*) AS push_disabled FROM push_subs WHERE disabled_at IS NOT NULL; SELECT COALESCE(SUM(suppressed),0) AS push_suppressed FROM cap_counters WHERE kind IN ('push_hour','push_watch_hour') AND scope_id = strftime('%Y-%m-%dT%H','now'); SELECT COUNT(*) AS push_dlq FROM push_dlq;" |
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
  const failures = [];
  if (lag !== null && lag > 900) failures.push(`notification lag ${lag}s`);
  if ((payload?.[1]?.results?.[0]?.pending ?? 0) > 500) failures.push("pending > 500");
  if ((payload?.[2]?.results?.[0]?.dlq ?? 0) > 100) failures.push("notification DLQ > 100");
  if ((payload?.[4]?.results?.[0]?.watch_pending ?? 0) > 500) failures.push("watch pending > 500");
  if ((payload?.[8]?.results?.[0]?.push_dlq ?? 0) > 0) failures.push("push DLQ > 0");
  if (cursors.last_prune_at && now - cursors.last_prune_at > 7200) failures.push("prune stale");
  console.log(JSON.stringify({
    cursors,
    notifyLagSeconds: lag,
    pending: payload?.[1]?.results?.[0]?.pending ?? null,
    dlq: payload?.[2]?.results?.[0]?.dlq ?? null,
    notifications: payload?.[3]?.results?.[0]?.notifications ?? null,
    watchPending: payload?.[4]?.results?.[0]?.watch_pending ?? null,
    pushActive: payload?.[5]?.results?.[0]?.push_active ?? null,
    pushDisabled: payload?.[6]?.results?.[0]?.push_disabled ?? null,
    pushSuppressedThisHour: payload?.[7]?.results?.[0]?.push_suppressed ?? null,
    pushDlq: payload?.[8]?.results?.[0]?.push_dlq ?? null,
    failures
  }, null, 2));
  if (failures.length > 0) process.exitCode = 1;
});
'
