#!/usr/bin/env bash
set -euo pipefail

npx wrangler d1 execute hackernewschat \
  --local \
  --config wrangler.toml \
  --file fixtures/d1/local.sql
