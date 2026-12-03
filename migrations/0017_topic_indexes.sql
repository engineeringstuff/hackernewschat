CREATE INDEX idx_topic_pending_story ON topic_pending(story_id);
CREATE INDEX idx_topic_digests_user_created ON topic_digests(username, created_at);
CREATE INDEX idx_topic_dlq_story_topic ON topic_dlq(story_id, topic_id);
