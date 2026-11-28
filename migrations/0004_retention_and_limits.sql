ALTER TABLE claims ADD COLUMN backfilled_at INTEGER;

ALTER TABLE notifications ADD COLUMN checked_at INTEGER;

CREATE INDEX idx_notifications_checked_at ON notifications(checked_at);

CREATE TABLE rate_events (
  key TEXT NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, day)
);
