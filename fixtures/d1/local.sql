INSERT INTO claims (username, notify_since)
VALUES ('pg', unixepoch())
ON CONFLICT(username) DO NOTHING;

INSERT INTO claimed_comments (comment_id, username, created_at_i)
VALUES (123456, 'pg', unixepoch())
ON CONFLICT(comment_id) DO NOTHING;

INSERT INTO notifications (
  username,
  comment_id,
  story_id,
  parent_id,
  author,
  story_title,
  snippet,
  parent_excerpt,
  created_at
)
VALUES (
  'pg',
  654321,
  1,
  123456,
  'dang',
  'Local fixture story',
  'This is a local notification fixture.',
  'This is the parent excerpt.',
  unixepoch()
)
ON CONFLICT(username, comment_id) DO NOTHING;
