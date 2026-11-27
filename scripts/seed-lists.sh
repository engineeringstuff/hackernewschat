#!/usr/bin/env bash
set -euo pipefail

base_url="${BASE_URL:-http://127.0.0.1:8787}"
limit="${LIMIT:-60}"

curl -fsS -X POST "${base_url}/api/dev/refresh-lists?limit=${limit}"
printf '\n'
