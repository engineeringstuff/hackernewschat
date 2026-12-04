CREATE TABLE saved_stories (
  username TEXT NOT NULL,
  story_id INTEGER NOT NULL,
  story_title TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (username, story_id)
);
