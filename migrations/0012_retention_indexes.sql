CREATE INDEX IF NOT EXISTS idx_notify_dlq_created_at ON notify_dlq(created_at);
CREATE INDEX IF NOT EXISTS idx_rate_events_day ON rate_events(day);
CREATE INDEX IF NOT EXISTS idx_claimed_comments_created_at_i ON claimed_comments(created_at_i);
CREATE INDEX IF NOT EXISTS idx_claimed_stories_created_at_i ON claimed_stories(created_at_i);
CREATE INDEX IF NOT EXISTS idx_claim_proofs_expires_at ON claim_proofs(expires_at);
CREATE INDEX IF NOT EXISTS idx_pair_codes_expires_at ON pair_codes(expires_at);
CREATE INDEX IF NOT EXISTS idx_claim_recoveries_execute_after ON claim_recoveries(execute_after);
CREATE INDEX IF NOT EXISTS idx_notifications_dismissed_at ON notifications(dismissed_at);
