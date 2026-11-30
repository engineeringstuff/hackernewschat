CREATE TABLE watched_stories (
  username TEXT NOT NULL,
  story_id INTEGER NOT NULL,
  story_title TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (username, story_id)
);

CREATE INDEX idx_watched_stories_story_id ON watched_stories(story_id);
CREATE INDEX idx_watched_stories_expires_at ON watched_stories(expires_at);

CREATE TABLE watch_pending (
  username TEXT NOT NULL,
  story_id INTEGER NOT NULL,
  story_title TEXT,
  comment_count INTEGER NOT NULL DEFAULT 0,
  latest_comment_id INTEGER NOT NULL,
  latest_parent_id INTEGER,
  latest_author TEXT NOT NULL,
  latest_snippet TEXT,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  due_at INTEGER NOT NULL,
  PRIMARY KEY (username, story_id)
);

CREATE INDEX idx_watch_pending_due_at ON watch_pending(due_at);

CREATE TABLE watch_seen (
  username TEXT NOT NULL,
  comment_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (username, comment_id)
);

CREATE INDEX idx_watch_seen_created_at ON watch_seen(created_at);

ALTER TABLE notifications ADD COLUMN kind TEXT NOT NULL DEFAULT 'reply';
