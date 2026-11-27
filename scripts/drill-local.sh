#!/usr/bin/env bash
set -euo pipefail

suffix="$(date +%s)"
database_id="$(node -e 'console.log(require("node:crypto").randomUUID())')"
config=".wrangler/restore-drill.toml"
database="hackernewschat-restore-drill-${suffix}"
backup=".backup/local.sql"

mkdir -p .backup .wrangler
trap 'rm -f "$config"' EXIT

echo "Exporting the local D1 database to ${backup}."
npx wrangler d1 export hackernewschat --local --output "$backup" --config wrangler.toml

sed \
  -e "s/^name = \"hackernewschat\"/name = \"${database}\"/" \
  -e "s/^database_name = \"hackernewschat\"/database_name = \"${database}\"/" \
  -e "s/^database_id = \".*\"/database_id = \"${database_id}\"/" \
  wrangler.toml > "$config"

echo "Importing the backup into a temporary local database."
npx wrangler d1 execute "$database" --local --file "$backup" --config "$config"

echo "Verifying the restored schema and fixture."
npx wrangler d1 execute "$database" --local --config "$config" --command \
  "SELECT count(*) AS tables FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'; SELECT username FROM claims WHERE username = 'pg';"
