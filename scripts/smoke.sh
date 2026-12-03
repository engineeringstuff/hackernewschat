#!/usr/bin/env bash
set -euo pipefail

: "${BASE_URL:?Set BASE_URL to the deployed Worker origin}"
BASE_URL="${BASE_URL%/}"
item_id="${ITEM_ID:-1}"
expected_environment="${EXPECTED_ENVIRONMENT:-}"
site_origin="$BASE_URL"
if [[ -n "$expected_environment" ]]; then
  config="wrangler.${expected_environment}.toml"
  if [[ ! -f "$config" ]]; then
    echo "Missing $config; run smoke from the repository root." >&2
    exit 1
  fi
  configured_origin="$(sed -n 's/^SITE_ORIGIN[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$config" | head -1)"
  if [[ -z "$configured_origin" ]]; then
    echo "Could not read SITE_ORIGIN from $config" >&2
    exit 1
  fi
  site_origin="${configured_origin%/}"
fi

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

robots_header="$(
  curl --max-time 30 -sS -D - -o /dev/null "${BASE_URL}/" |
    tr -d '\r' |
    awk 'tolower($1)=="x-robots-tag:" {print tolower($0)}'
)"
if [[ "$expected_environment" == "staging" ]]; then
  if [[ "$robots_header" != *"noindex"* ]]; then
    echo "expected staging X-Robots-Tag noindex, got: ${robots_header:-none}" >&2
    exit 1
  fi
elif [[ "$robots_header" == *"noindex"* ]]; then
  echo "production unexpectedly has X-Robots-Tag noindex (cache leak?)" >&2
  exit 1
fi

if [[ "$expected_environment" == "staging" ]]; then
  for path in /robots.txt /sitemap.xml /llms.txt; do
    seo_robots_header="$(
      curl --max-time 30 -sS -D - -o /dev/null "${BASE_URL}${path}" |
        tr -d '\r' |
        awk 'tolower($1)=="x-robots-tag:" {print tolower($0)}'
    )"
    if [[ "$seo_robots_header" != *"noindex"* ]]; then
      echo "expected staging ${path} X-Robots-Tag noindex, got: ${seo_robots_header:-none}" >&2
      exit 1
    fi
  done
fi

home_html="$(curl --max-time 30 -fsS "${BASE_URL}/")"
case "$home_html" in
  *"<link rel=\"canonical\" href=\"${site_origin}/\""*) ;;
  *)
    echo "home canonical is missing or not absolute for ${site_origin}" >&2
    exit 1
    ;;
esac
case "$home_html" in
  *"content=\"${site_origin}/og-image-v2.png\""*) ;;
  *)
    echo "home og:image is missing or not absolute for ${site_origin}" >&2
    exit 1
    ;;
esac
case "$home_html" in
  *"application/ld+json"*) ;;
  *)
    echo "home is missing JSON-LD" >&2
    exit 1
    ;;
esac

for asset in og-image-v2.png favicon.ico; do
  asset_status="$(curl --max-time 30 -sS -o /dev/null -w '%{http_code}' "${BASE_URL}/${asset}")"
  if [[ "$asset_status" != "200" ]]; then
    echo "expected /${asset} to return 200, got ${asset_status}" >&2
    exit 1
  fi
done

news_html="$(curl --max-time 30 -fsS "${BASE_URL}/news")"
case "$news_html" in
  *"<link rel=\"canonical\" href=\"${site_origin}/\""*) ;;
  *)
    echo "/news canonical does not point at the home page" >&2
    exit 1
    ;;
esac

item_html="$(curl --max-time 30 -fsS "${BASE_URL}/item?id=${item_id}")"
for needle in 'property="og:image"' 'content="summary_large_image"' 'property="og:type" content="article"'; do
  if [[ "$item_html" != *"$needle"* ]]; then
    echo "item page missing ${needle}" >&2
    exit 1
  fi
done

sitemap="$(curl --max-time 30 -fsS "${BASE_URL}/sitemap.xml")"
case "$sitemap" in
  *"<loc>${site_origin}/</loc>"*) ;;
  *)
    echo "sitemap is missing the absolute home URL" >&2
    exit 1
    ;;
esac
if [[ "$sitemap" == *"/item"* ]]; then
  echo "sitemap unexpectedly lists /item" >&2
  exit 1
fi
if [[ "$sitemap" == *"<loc>${site_origin}/news</loc>"* ]]; then
  echo "sitemap lists the duplicate /news tab" >&2
  exit 1
fi

if [[ "${SKIP_INDEXNOW_CHECK:-0}" != "1" ]]; then
  indexnow_key="$(
    sed -n 's/^export const INDEXNOW_KEY = "\([^"]*\)".*/\1/p' src/shared/site.ts | head -1
  )"
  if [[ -z "$indexnow_key" ]]; then
    echo "Could not read INDEXNOW_KEY from src/shared/site.ts" >&2
    exit 1
  fi
  indexnow_body="$(curl --max-time 30 -fsS "${BASE_URL}/${indexnow_key}.txt")"
  if [[ "$indexnow_body" != "$indexnow_key" ]]; then
    echo "IndexNow key file did not match the configured key" >&2
    exit 1
  fi
fi

robots="$(curl --max-time 30 -fsS "${BASE_URL}/robots.txt")"
case "$robots" in
  *"Sitemap: ${site_origin}/sitemap.xml"*) ;;
  *)
    echo "robots.txt is missing the sitemap reference" >&2
    exit 1
    ;;
esac
case "$robots" in
  *"Disallow: /notifications"*) ;;
  *)
    echo "robots.txt is missing private-path disallows" >&2
    exit 1
    ;;
esac

curl --max-time 30 -fsS -o /dev/null "${BASE_URL}/llms.txt"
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

waitlist_status="$(curl --max-time 30 -sS -o /dev/null -w '%{http_code}' "${BASE_URL}/waitlist")"
if [[ "$waitlist_status" != "410" ]]; then
  echo "expected retired /waitlist to return 410, got ${waitlist_status}" >&2
  exit 1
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
