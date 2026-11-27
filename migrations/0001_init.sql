CREATE TABLE claims (
  username TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  notify_since INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen_at INTEGER,
  verified_at INTEGER,
  prefs_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE claimed_comments (
  comment_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  created_at_i INTEGER NOT NULL
);

CREATE TABLE claimed_stories (
  story_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  created_at_i INTEGER NOT NULL
);

CREATE TABLE comment_authors (
  comment_id INTEGER PRIMARY KEY,
  author TEXT NOT NULL,
  checked_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE claim_tokens (
  token_hash TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  device_id TEXT NOT NULL,
  label TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen_at INTEGER,
  last_bookmark INTEGER
);

CREATE TABLE claim_proofs (
  token_hash TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  used_at INTEGER
);

CREATE TABLE claim_recoveries (
  username TEXT PRIMARY KEY,
  requested_at INTEGER NOT NULL DEFAULT (unixepoch()),
  execute_after INTEGER NOT NULL,
  proof_hash TEXT NOT NULL
);

CREATE TABLE pair_codes (
  username TEXT PRIMARY KEY,
  code_hmac TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE push_subs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  device_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  vapid_version INTEGER NOT NULL DEFAULT 1,
  ua TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_used_at INTEGER,
  disabled_at INTEGER,
  UNIQUE (username, endpoint)
);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  comment_id INTEGER NOT NULL,
  story_id INTEGER,
  parent_id INTEGER,
  author TEXT NOT NULL,
  story_title TEXT,
  snippet TEXT,
  parent_excerpt TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  read_at INTEGER,
  dismissed_at INTEGER,
  deleted_at INTEGER,
  UNIQUE (username, comment_id)
);

CREATE TABLE cap_counters (
  username TEXT NOT NULL,
  kind TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  suppressed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (username, kind, scope_id, day)
);

CREATE TABLE cap_seen (
  username TEXT NOT NULL,
  comment_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (username, comment_id)
);

CREATE TABLE notify_pending (
  comment_id INTEGER PRIMARY KEY,
  parent_id INTEGER,
  story_id INTEGER,
  author TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL
);

CREATE TABLE cursor (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

CREATE INDEX idx_notifications_username_dismissed_id
  ON notifications(username, dismissed_at, id DESC);

CREATE INDEX idx_notifications_created_at ON notifications(created_at);

CREATE INDEX idx_notifications_unread
  ON notifications(username, id DESC)
  WHERE read_at IS NULL AND dismissed_at IS NULL AND deleted_at IS NULL;

CREATE INDEX idx_cap_counters_day ON cap_counters(day);

CREATE INDEX idx_cap_seen_day ON cap_seen(day);

CREATE INDEX idx_notify_pending_next_attempt_at ON notify_pending(next_attempt_at);

CREATE INDEX idx_claimed_comments_username ON claimed_comments(username);

CREATE INDEX idx_claimed_stories_username ON claimed_stories(username);

CREATE INDEX idx_comment_authors_checked_at ON comment_authors(checked_at);

CREATE INDEX idx_claim_tokens_username ON claim_tokens(username);

CREATE INDEX idx_claim_proofs_username ON claim_proofs(username);

CREATE INDEX idx_push_subs_username ON push_subs(username);

CREATE INDEX idx_push_subs_device_id ON push_subs(device_id);

INSERT INTO cursor (name, value) VALUES
  ('notify_last_success', 0),
  ('heartbeat', 0),
  ('last_prune_at', 0);
