#!/usr/bin/env bash

lock_dir=".wrangler/deploy.lock"

acquire_deploy_lock() {
  mkdir -p .wrangler

  if ! mkdir "$lock_dir" 2>/dev/null; then
    if [[ -f "$lock_dir/pid" ]] && kill -0 "$(cat "$lock_dir/pid")" 2>/dev/null; then
      echo "Another deploy, rollback, or restore is already running." >&2
      exit 1
    fi
    rm -rf "$lock_dir"
    mkdir "$lock_dir"
  fi

  echo "$$" > "$lock_dir/pid"
  trap 'rm -rf "$lock_dir"' EXIT
}
