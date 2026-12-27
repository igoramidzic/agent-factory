-- When the latest run began. It stays once that run has ended, and the next one replaces it.
ALTER TABLE reviews ADD COLUMN started_at timestamptz;
