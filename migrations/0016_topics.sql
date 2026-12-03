-- Topic subscriptions: page-1 capture, classification, fan-out, and digest delivery.

CREATE TABLE story_page1 (
  story_id INTEGER PRIMARY KEY,
  first_page1_at INTEGER NOT NULL,
  is_page1 INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  url TEXT,
  author TEXT,
  suppress_fanout INTEGER NOT NULL DEFAULT 0,
  fanout_enqueued_at INTEGER
);
CREATE INDEX idx_story_page1_page1 ON story_page1(is_page1, first_page1_at);

CREATE TABLE story_topic_scores (
  story_id INTEGER NOT NULL,
  topic_id TEXT NOT NULL,
  score REAL NOT NULL,
  model TEXT NOT NULL,
  topic_revision TEXT NOT NULL,
  classified_at INTEGER NOT NULL,
  PRIMARY KEY (story_id, topic_id)
);
CREATE INDEX idx_story_topic_scores_topic ON story_topic_scores(topic_id, score);

CREATE TABLE topic_classify_queue (
  story_id INTEGER PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_topic_classify_queue_next ON topic_classify_queue(next_attempt_at);

CREATE TABLE topic_classification_failures (
  story_id INTEGER NOT NULL,
  topic_id TEXT NOT NULL,
  topic_revision TEXT NOT NULL,
  model TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  terminal_at INTEGER,
  last_error TEXT,
  PRIMARY KEY (story_id, topic_id)
);
CREATE INDEX idx_topic_classification_failures_next
  ON topic_classification_failures(next_attempt_at);
CREATE INDEX idx_topic_classification_failures_terminal
  ON topic_classification_failures(terminal_at);

CREATE TABLE topic_subscriptions (
  username TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (username, topic_id)
);
CREATE INDEX idx_topic_subscriptions_topic ON topic_subscriptions(topic_id, username);

CREATE TABLE topic_fanout (
  story_id INTEGER NOT NULL,
  topic_id TEXT NOT NULL,
  score REAL NOT NULL,
  cursor_username TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (story_id, topic_id)
);
CREATE INDEX idx_topic_fanout_next_attempt ON topic_fanout(next_attempt_at);

CREATE TABLE topic_pending (
  username TEXT NOT NULL,
  story_id INTEGER NOT NULL,
  topic_id TEXT NOT NULL,
  score REAL NOT NULL,
  story_title TEXT,
  story_url TEXT,
  story_author TEXT,
  enqueued_at INTEGER NOT NULL,
  deferred_until INTEGER,
  PRIMARY KEY (username, story_id)
);
CREATE INDEX idx_topic_pending_user_enqueued ON topic_pending(username, enqueued_at);
CREATE INDEX idx_topic_pending_user_check ON topic_pending(username, deferred_until);
CREATE INDEX idx_topic_pending_enqueued ON topic_pending(enqueued_at);

CREATE TABLE topic_notified (
  username TEXT NOT NULL,
  story_id INTEGER NOT NULL,
  notified_at INTEGER NOT NULL,
  PRIMARY KEY (username, story_id)
);
CREATE INDEX idx_topic_notified_story ON topic_notified(story_id);
CREATE INDEX idx_topic_notified_notified_at ON topic_notified(notified_at);

CREATE TABLE topic_digests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  story_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  push_state TEXT NOT NULL DEFAULT 'pending',
  push_handled_at INTEGER,
  push_attempts INTEGER NOT NULL DEFAULT 0,
  next_push_attempt_at INTEGER NOT NULL DEFAULT 0,
  read_at INTEGER,
  dismissed_at INTEGER,
  deleted_at INTEGER,
  UNIQUE (username, window_start)
);
CREATE INDEX idx_topic_digests_username ON topic_digests(username, id DESC);
CREATE INDEX idx_topic_digests_pending_push
  ON topic_digests(push_state, next_push_attempt_at);
CREATE INDEX idx_topic_digests_created_at ON topic_digests(created_at);

CREATE TABLE topic_digest_items (
  digest_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  story_id INTEGER NOT NULL,
  topic_id TEXT NOT NULL,
  topic_label TEXT,
  score REAL NOT NULL,
  story_title TEXT,
  story_url TEXT,
  story_author TEXT,
  rank INTEGER NOT NULL,
  PRIMARY KEY (digest_id, story_id)
);
CREATE INDEX idx_topic_digest_items_username ON topic_digest_items(username, digest_id);
CREATE INDEX idx_topic_digest_items_story ON topic_digest_items(story_id);
CREATE UNIQUE INDEX idx_topic_digest_items_user_story
  ON topic_digest_items(username, story_id);

CREATE TABLE topic_flush_leases (
  username TEXT PRIMARY KEY,
  lease_until INTEGER NOT NULL
);
CREATE INDEX idx_topic_flush_leases_lease_until ON topic_flush_leases(lease_until);

CREATE TABLE topic_dlq (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  story_id INTEGER NOT NULL,
  topic_id TEXT,
  username TEXT,
  payload TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_topic_dlq_created ON topic_dlq(created_at);
CREATE INDEX idx_topic_dlq_username ON topic_dlq(username);
