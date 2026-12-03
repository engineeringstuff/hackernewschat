CREATE TABLE topic_flush_due (
  username TEXT PRIMARY KEY,
  due_at INTEGER NOT NULL
);
CREATE INDEX idx_topic_flush_due_at ON topic_flush_due(due_at);

INSERT INTO topic_flush_due (username, due_at)
SELECT username, MIN(enqueued_at) FROM topic_pending GROUP BY username;
