CREATE TABLE live_metrics (
  day TEXT NOT NULL,
  event TEXT NOT NULL,
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day, event, bucket)
);
