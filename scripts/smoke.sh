#!/usr/bin/env bash
set -euo pipefail

: "${BASE_URL:?Set BASE_URL to the deployed Worker origin}"
BASE_URL="${BASE_URL%/}"
item_id="${ITEM_ID:-1}"
expected_environment="${EXPECTED_ENVIRONMENT:-}"

echo "Smoke testing ${BASE_URL}"

curl --max-time 30 -fsS "${BASE_URL}/api/health" |
  EXPECTED_ENVIRONMENT="$expected_environment" node -e '
let input = "";
process.stdin.on("data", (chunk) => {
  input += chunk;
});
process.stdin.on("end", () => {
  const body = JSON.parse(input);
  if (!body.ok) {
    console.error("health check failed");
    process.exit(1);
  }
  if (process.env.EXPECTED_ENVIRONMENT && body.environment !== process.env.EXPECTED_ENVIRONMENT) {
    console.error(`environment mismatch: expected ${process.env.EXPECTED_ENVIRONMENT}, got ${body.environment}`);
    process.exit(1);
  }
  if (process.env.EXPECT_PUSH === "1" && (!body.push?.configured || !body.push?.keyPairValid)) {
    console.error("push configuration/key-pair check failed", body.push);
    process.exit(1);
  }
  console.log(`health ok: ${body.environment}`);
});
'

curl --max-time 30 -fsS -o /dev/null "${BASE_URL}/"
curl --max-time 30 -fsS -o /dev/null "${BASE_URL}/news"
curl --max-time 30 -fsS -o /dev/null "${BASE_URL}/waitlist"
curl --max-time 30 -fsS -o /dev/null "${BASE_URL}/item?id=${item_id}"
curl --max-time 30 -fsS -o /dev/null "${BASE_URL}/api/story/${item_id}/meta"
curl --max-time 30 -fsS -o /dev/null "${BASE_URL}/claim"
curl --max-time 30 -fsS -o /dev/null "${BASE_URL}/pair"
curl --max-time 30 -fsS -o /dev/null "${BASE_URL}/recover"
curl --max-time 30 -fsS -o /dev/null "${BASE_URL}/notifications"

unread_status="$(curl --max-time 30 -sS -o /dev/null -w '%{http_code}' "${BASE_URL}/api/unread")"
if [[ "$unread_status" != "401" ]]; then
  echo "expected signed-out /api/unread to return 401, got ${unread_status}" >&2
  exit 1
fi

if [[ -n "${WAITLIST_SMOKE_EMAIL:-}" ]]; then
  curl --max-time 30 -fsS -o /dev/null \
    -X POST \
    -H "origin: ${BASE_URL%/}" \
    -H "content-type: application/json" \
    --data "{\"email\":\"${WAITLIST_SMOKE_EMAIL}\"}" \
    "${BASE_URL}/api/waitlist"
  echo "waitlist write ok"
fi

etag=""
for _ in $(seq 1 12); do
  etag="$(
    curl --max-time 30 -fsS -D - -o /dev/null "${BASE_URL}/news" |
      tr -d '\r' |
      awk 'tolower($1) == "etag:" { print $2 }'
  )"
  if [[ -n "$etag" ]]; then
    break
  fi
  sleep 5
done

if [[ -z "$etag" ]]; then
  echo "List snapshot/ETag missing; seed R2 or wait for the Cron snapshot build." >&2
  exit 1
fi

status="$(
  curl --max-time 30 -sS -o /dev/null -w '%{http_code}' \
    -H "if-none-match: ${etag}" \
    "${BASE_URL}/news"
)"
if [[ "$status" != "304" ]]; then
  echo "ETag check failed: expected 304, got ${status}" >&2
  exit 1
fi

echo "ETag 304 ok"
echo "Smoke test passed."
