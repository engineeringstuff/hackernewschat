#!/usr/bin/env bash
set -euo pipefail

domain="${DOMAIN:-hackandchat.com}"
fail=0

a_record="$(dig +short A "$domain" | head -1)"
aaaa_record="$(dig +short AAAA "$domain" | head -1)"
mx_record="$(dig +short MX "$domain" | head -1)"

if [[ -z "$a_record" && -z "$aaaa_record" ]]; then
  echo "$domain: no A/AAAA record" >&2
  fail=1
else
  echo "$domain: A=${a_record:-none} AAAA=${aaaa_record:-none}"
fi

if [[ -z "$mx_record" ]]; then
  echo "$domain: no MX record (Email Routing/mailboxes not live)" >&2
  fail=1
else
  echo "$domain: MX=$mx_record"
fi

if [[ "$fail" -ne 0 ]]; then
  echo "Domain is not ready for a public launch." >&2
  exit 1
fi
