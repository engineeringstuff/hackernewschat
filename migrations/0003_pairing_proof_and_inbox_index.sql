ALTER TABLE pair_codes ADD COLUMN pair_id TEXT;

ALTER TABLE claim_proofs ADD COLUMN device_id TEXT;

CREATE INDEX idx_notifications_username_created_at
  ON notifications(username, created_at DESC, id DESC);

CREATE TABLE notify_dlq (
  comment_id INTEGER PRIMARY KEY,
  username TEXT,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
