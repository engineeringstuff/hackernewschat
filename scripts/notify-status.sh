#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "$0")/account.sh"
require_cloudflare_account
environment="${1:-staging}"
config="wrangler.${environment}.toml"
database="hackernewschat-${environment}"
topics_enabled="$(sed -n 's/^TOPIC_CLASSIFY_ENABLED = "\([^"]*\)".*/\1/p' "$config" | head -1)"

main_json="$(npx wrangler d1 execute "$database" \
  --remote \
  --config "$config" \
  --json \
  --command "SELECT name, value FROM cursor WHERE name IN ('heartbeat','notify_last_success','notify_tail_at','last_prune_at','topics_revision','topic_jev_requests','topic_jev_input_tokens','topic_jev_output_tokens','topic_jev_last_success_at','topic_jev_open_until'); SELECT COUNT(*) AS pending FROM notify_pending; SELECT COUNT(*) AS dlq FROM notify_dlq; SELECT COUNT(*) AS notifications FROM notifications; SELECT COUNT(*) AS watch_pending FROM watch_pending; SELECT COUNT(*) AS push_active FROM push_subs WHERE disabled_at IS NULL; SELECT COUNT(*) AS push_disabled FROM push_subs WHERE disabled_at IS NOT NULL; SELECT COALESCE(SUM(suppressed),0) AS push_suppressed FROM cap_counters WHERE kind IN ('push_hour','push_watch_hour','push_topic_hour') AND scope_id = strftime('%Y-%m-%dT%H','now'); SELECT COUNT(*) AS push_dlq FROM push_dlq;")"

topic_json=""
daily_json=""
if [[ "$topics_enabled" == "1" ]]; then
  topic_json="$(npx wrangler d1 execute "$database" \
    --remote \
    --config "$config" \
    --json \
    --command "SELECT COUNT(*) AS topic_queue FROM topic_classify_queue; SELECT COUNT(*) AS topic_fanout FROM topic_fanout; SELECT COUNT(*) AS topic_pending FROM topic_pending; SELECT COUNT(*) AS topic_dlq FROM topic_dlq; SELECT COUNT(*) AS topic_push_pending FROM topic_digests WHERE push_state IN ('pending','failed'); SELECT COUNT(*) AS topic_failures FROM topic_classification_failures; SELECT COUNT(*) AS topic_auth FROM topic_classification_failures WHERE last_error LIKE 'Jev HTTP 401%' OR last_error LIKE 'Jev HTTP 403%';" \
    2>/dev/null || true)"
  daily_json="$(npx wrangler d1 execute "$database" \
    --remote \
    --config "$config" \
    --json \
    --command "SELECT requests, input_tokens, output_tokens FROM topic_jev_usage WHERE day = strftime('%Y-%m-%d','now');" \
    2>/dev/null || true)"
fi

printf '%s' "$main_json" | TOPICS_ENABLED="$topics_enabled" TOPIC_JSON="$topic_json" DAILY_JSON="$daily_json" node scripts/notify-status-report.mjs
