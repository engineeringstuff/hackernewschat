CREATE TABLE push_clicks (
  sig_hash TEXT PRIMARY KEY,
  subscription_id INTEGER NOT NULL,
  used_at INTEGER NOT NULL
);

CREATE INDEX idx_push_clicks_used_at ON push_clicks(used_at);

CREATE TABLE push_dlq (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id INTEGER,
  username TEXT,
  notification_id INTEGER,
  comment_id INTEGER,
  payload TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_push_dlq_created_at ON push_dlq(created_at);
