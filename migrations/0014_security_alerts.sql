CREATE TABLE security_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_security_alerts_username_created_at ON security_alerts(username, created_at);
